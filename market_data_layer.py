"""Stage 4: Provider-independent market-data layer (live + historical interface),
normalized tick model, tick validation, bounded exponential backoff with jitter,
AngelOneLiveAdapter, KotakNeoProvider, and config-driven provider selection.

All external SDKs and unverified endpoints are isolated behind adapters so unit
and CI tests run strictly against mocks and sanitized fixtures with zero secrets.
"""
from __future__ import annotations

import datetime as dt
import logging
import math
import os
import random
import threading
import time
from abc import abstractmethod
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Dict, Iterable, List, Optional, Sequence, Tuple
from zoneinfo import ZoneInfo

import pandas as pd

from providers import (
    AngelOneProvider,
    MarketDataProvider,
    YFinanceProvider,
    _totp_now,
    install_secret_redaction_filter,
    register_secret,
)

IST = ZoneInfo("Asia/Kolkata")
UTC = dt.timezone.utc

logger = logging.getLogger("screener.market_data")
install_secret_redaction_filter()


class ProviderError(RuntimeError):
    """Base error raised by market-data adapters."""


class AuthenticationError(ProviderError):
    """Raised when provider authentication or token refresh fails."""


class RateLimitError(ProviderError):
    """Raised when a provider enforces a rate limit or connection/batch quota."""


@dataclass(frozen=True)
class NormalizedTick:
    """Provider-independent normalized live tick."""

    exchange: str
    symbol: str
    instrument_token: str
    last_price: float
    last_quantity: Optional[int]
    cumulative_volume: Optional[int]
    exchange_timestamp: dt.datetime
    receive_timestamp: dt.datetime
    provider_meta: Dict[str, Any] = field(default_factory=dict)


@dataclass
class ProviderHealth:
    """Health and diagnostic snapshot for a market-data provider."""

    provider: str
    authenticated: bool = False
    connected: bool = False
    subscribed_count: int = 0
    reconnect_attempts: int = 0
    last_tick_utc: Optional[str] = None
    last_heartbeat_utc: Optional[str] = None
    last_error: Optional[str] = None
    rate_limit_hits: int = 0


@dataclass
class ReconnectPolicy:
    """Bounded exponential backoff with jitter for WebSocket reconnects."""

    base_delay_s: float = 1.0
    max_delay_s: float = 30.0
    multiplier: float = 2.0
    max_attempts: int = 5
    jitter_min: float = 0.5
    jitter_max: float = 1.5
    rng: Callable[[float, float], float] = random.uniform

    def compute_delay(self, attempt: int) -> float:
        """Compute bounded jittered delay for zero-based reconnect attempt."""
        idx = max(0, int(attempt))
        raw = min(self.max_delay_s, self.base_delay_s * (self.multiplier ** idx))
        factor = float(self.rng(self.jitter_min, self.jitter_max))
        return round(max(0.0, min(self.max_delay_s, raw * factor)), 4)

    def can_retry(self, attempt: int) -> bool:
        return int(attempt) < int(self.max_attempts)


class TickValidator:
    """Validates normalized ticks against malformed, duplicate, out-of-order, and stale rules."""

    def __init__(self, max_age_seconds: float = 120.0) -> None:
        self.max_age_seconds = float(max_age_seconds)
        self._lock = threading.Lock()
        self._last_ts: Dict[Tuple[str, str], dt.datetime] = {}
        self._last_sig: Dict[Tuple[str, str], Tuple[Any, ...]] = {}
        self.stats: Dict[str, int] = {
            "accepted": 0,
            "rejected_malformed": 0,
            "rejected_duplicate": 0,
            "rejected_out_of_order": 0,
            "rejected_stale": 0,
        }

    def validate(self, tick: NormalizedTick) -> Tuple[bool, str]:
        """Validate a NormalizedTick. Returns (is_valid, reason)."""
        if (
            not tick.symbol
            or not str(tick.symbol).strip()
            or not tick.instrument_token
            or not str(tick.instrument_token).strip()
            or tick.exchange_timestamp is None
            or tick.receive_timestamp is None
            or not math.isfinite(float(tick.last_price))
            or float(tick.last_price) <= 0.0
        ):
            with self._lock:
                self.stats["rejected_malformed"] += 1
            return False, "malformed"

        if tick.last_quantity is not None and int(tick.last_quantity) < 0:
            with self._lock:
                self.stats["rejected_malformed"] += 1
            return False, "malformed"
        if tick.cumulative_volume is not None and int(tick.cumulative_volume) < 0:
            with self._lock:
                self.stats["rejected_malformed"] += 1
            return False, "malformed"

        ex_ts = tick.exchange_timestamp.astimezone(UTC) if tick.exchange_timestamp.tzinfo else tick.exchange_timestamp.replace(tzinfo=UTC)
        rx_ts = tick.receive_timestamp.astimezone(UTC) if tick.receive_timestamp.tzinfo else tick.receive_timestamp.replace(tzinfo=UTC)

        age_s = (rx_ts - ex_ts).total_seconds()
        if age_s < -float(getattr(self, "max_future_skew_seconds", 2.0)):
            with self._lock:
                self.stats["rejected_malformed"] += 1
            return False, "future_timestamp"
        if age_s > self.max_age_seconds:
            with self._lock:
                self.stats["rejected_stale"] += 1
            return False, "stale"

        key = (str(tick.exchange).upper(), str(tick.instrument_token))
        sig = (ex_ts, float(tick.last_price), tick.last_quantity, tick.cumulative_volume)

        with self._lock:
            prev_sig = self._last_sig.get(key)
            if prev_sig == sig:
                self.stats["rejected_duplicate"] += 1
                return False, "duplicate"

            prev_ts = self._last_ts.get(key)
            if prev_ts is not None and ex_ts < prev_ts:
                self.stats["rejected_out_of_order"] += 1
                return False, "out_of_order"

            self._last_ts[key] = ex_ts
            self._last_sig[key] = sig
            self.stats["accepted"] += 1
        return True, "ok"


def chunk_batches(items: Sequence[Any], batch_size: int) -> List[List[Any]]:
    """Split items into non-empty batches of at most batch_size."""
    size = max(1, int(batch_size))
    return [list(items[i : i + size]) for i in range(0, len(items), size)]


class LiveMarketDataAdapter(MarketDataProvider):
    """Common live + historical interface for market-data providers."""

    name: str = "adapter"
    max_batch_size: int = 100
    max_connections: int = 1

    def __init__(
        self,
        validator: Optional[TickValidator] = None,
        reconnect_policy: Optional[ReconnectPolicy] = None,
        sleep_fn: Callable[[float], None] = time.sleep,
    ) -> None:
        self.validator = validator or TickValidator()
        self.reconnect_policy = reconnect_policy or ReconnectPolicy()
        self._sleep = sleep_fn
        self._lock = threading.Lock()
        self._subscriptions: List[Dict[str, Any]] = []
        self._callbacks: List[Callable[[NormalizedTick], None]] = []
        self._health = ProviderHealth(provider=self.name)

    def add_tick_listener(self, cb: Callable[[NormalizedTick], None]) -> None:
        with self._lock:
            self._callbacks.append(cb)

    @abstractmethod
    def authenticate(self) -> bool:
        """Authenticate session and register any runtime secrets."""

    @abstractmethod
    def refresh_auth(self) -> bool:
        """Refresh session tokens."""

    @abstractmethod
    def map_instruments(self, symbols: Sequence[str]) -> Tuple[Dict[str, Dict[str, Any]], List[str]]:
        """Map symbols to provider instrument descriptors. Returns (mapped, unmapped)."""

    @abstractmethod
    def _send_subscribe_batch(self, batch: Sequence[Dict[str, Any]]) -> None:
        """Send one verified batch of subscriptions."""

    @abstractmethod
    def _send_unsubscribe_batch(self, batch: Sequence[Dict[str, Any]]) -> None:
        """Send one verified batch of unsubscriptions."""

    @abstractmethod
    def _open_connection(self) -> None:
        """Establish underlying WebSocket/stream connection."""

    @abstractmethod
    def _close_connection(self) -> None:
        """Close underlying WebSocket/stream connection."""

    @abstractmethod
    def _send_heartbeat(self) -> bool:
        """Send heartbeat/ping on the active connection."""

    @abstractmethod
    def normalize_tick(
        self,
        raw_payload: Dict[str, Any],
        receive_ts: Optional[dt.datetime] = None,
    ) -> NormalizedTick:
        """Convert provider-specific tick dict into NormalizedTick."""

    def subscribe(self, instruments: Sequence[Dict[str, Any]]) -> List[List[Dict[str, Any]]]:
        """Subscribe in verified batches and retain list for reconnect resubscription."""
        batches = chunk_batches(list(instruments), self.max_batch_size)
        for batch in batches:
            self._send_subscribe_batch(batch)
        with self._lock:
            existing_tokens = {str(x.get("instrument_token") or x.get("token")) for x in self._subscriptions}
            for item in instruments:
                tok = str(item.get("instrument_token") or item.get("token"))
                if tok not in existing_tokens:
                    self._subscriptions.append(dict(item))
                    existing_tokens.add(tok)
            self._health.subscribed_count = len(self._subscriptions)
        return batches

    def unsubscribe(self, instruments: Sequence[Dict[str, Any]]) -> List[List[Dict[str, Any]]]:
        """Unsubscribe in verified batches."""
        batches = chunk_batches(list(instruments), self.max_batch_size)
        for batch in batches:
            self._send_unsubscribe_batch(batch)
        remove_tokens = {str(x.get("instrument_token") or x.get("token")) for x in instruments}
        with self._lock:
            self._subscriptions = [
                x for x in self._subscriptions
                if str(x.get("instrument_token") or x.get("token")) not in remove_tokens
            ]
            self._health.subscribed_count = len(self._subscriptions)
        return batches

    def connect(self) -> bool:
        if not self._health.authenticated:
            self.authenticate()
        self._open_connection()
        with self._lock:
            subs = list(self._subscriptions)
        if subs:
            for batch in chunk_batches(subs, self.max_batch_size):
                self._send_subscribe_batch(batch)
        # M-30: Mark connected only after resubscribe completes
        with self._lock:
            self._health.connected = True
            self._health.last_error = None
        return True

    def disconnect(self) -> None:
        try:
            self._close_connection()
        finally:
            with self._lock:
                self._health.connected = False

    def heartbeat(self) -> bool:
        ok = self._send_heartbeat()
        if ok:
            with self._lock:
                self._health.last_heartbeat_utc = dt.datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
        return ok

    def reconnect(self) -> bool:
        """Reconnect with bounded exponential backoff + jitter and resubscribe active tokens."""
        with self._lock:
            self._health.connected = False
        attempt = 0
        while self.reconnect_policy.can_retry(attempt):
            delay = self.reconnect_policy.compute_delay(attempt)
            if delay > 0:
                self._sleep(delay)
            with self._lock:
                self._health.reconnect_attempts += 1
            try:
                self._open_connection()
                with self._lock:
                    subs = list(self._subscriptions)
                for batch in chunk_batches(subs, self.max_batch_size):
                    self._send_subscribe_batch(batch)
                # M-30: Mark connected only after all resubscribe batches succeed
                with self._lock:
                    self._health.connected = True
                    self._health.last_error = None
                return True
            except Exception as exc:
                with self._lock:
                    self._health.last_error = str(exc)
                logger.warning("%s reconnect attempt %d failed: %s", self.name, attempt + 1, exc)
                attempt += 1
        return False

    def on_raw_tick(
        self,
        raw_payload: Dict[str, Any],
        receive_ts: Optional[dt.datetime] = None,
    ) -> Optional[NormalizedTick]:
        """Normalize and validate an incoming raw tick; dispatch to listeners if valid."""
        try:
            tick = self.normalize_tick(raw_payload, receive_ts=receive_ts)
        except Exception as exc:
            with self._lock:
                self.validator.stats["rejected_malformed"] += 1
                self._health.last_error = f"tick_parse_error:{exc}"
            return None

        valid, _reason = self.validator.validate(tick)
        if not valid:
            return None

        with self._lock:
            self._health.last_tick_utc = tick.receive_timestamp.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
            cbs = list(self._callbacks)
        for cb in cbs:
            cb(tick)
        return tick

    def health_status(self) -> ProviderHealth:
        with self._lock:
            return ProviderHealth(**self._health.__dict__)


class AngelOneLiveAdapter(LiveMarketDataAdapter):
    """Adapter refactoring AngelOneProvider onto LiveMarketDataAdapter.

    Verified limits (SmartWebSocketV2 docs):
    - max_batch_size = 1000 token-mode subscriptions per session
    - max_connections = 3 concurrent WebSocket sessions per client code
    - heartbeat = ping/pong (~10s default)
    """

    name = "angelone"
    max_batch_size = 1000
    max_connections = 3

    def __init__(
        self,
        provider: Optional[AngelOneProvider] = None,
        ws_client: Optional[Any] = None,
        token_map: Optional[Dict[str, str]] = None,
        **kwargs: Any,
    ) -> None:
        super().__init__(**kwargs)
        self._provider = provider
        self._ws_client = ws_client
        self._token_map: Dict[str, str] = dict(token_map or {})
        self._rev_token_map: Dict[str, str] = {str(v): k for k, v in self._token_map.items()}

    def authenticate(self) -> bool:
        if self._provider is not None:
            auth_fn = getattr(self._provider, "_ensure_session", None) or getattr(self._provider, "login", None)
            if auth_fn is None:
                raise AuthenticationError("AngelOneProvider exposes neither _ensure_session nor login")
            auth_fn()
            with self._lock:
                self._health.authenticated = True
            return True
        if self._ws_client is not None:
            with self._lock:
                self._health.authenticated = True
            return True
        raise AuthenticationError("AngelOneProvider or ws_client required")

    def refresh_auth(self) -> bool:
        if self._provider is not None:
            self._provider._jwt_token = None
            self._provider._feed_token = None
            return self.authenticate()
        return self.authenticate()

    def map_instruments(self, symbols: Sequence[str]) -> Tuple[Dict[str, Dict[str, Any]], List[str]]:
        if self._token_map:
            mapped: Dict[str, Dict[str, Any]] = {}
            unmapped: List[str] = []
            for s in symbols:
                su = str(s).strip().upper()
                tok = self._token_map.get(su)
                if tok:
                    mapped[su] = {"symbol": su, "instrument_token": str(tok), "exchangeType": 1}
                    self._rev_token_map[str(tok)] = su
                else:
                    unmapped.append(su)
            return mapped, unmapped
        if self._provider is not None:
            valid, unmapped = self._provider.prepare(list(symbols))
            mapped = {}
            for s in valid:
                tok = self._provider._token_map.get(s)
                if tok:
                    mapped[s] = {"symbol": s, "instrument_token": str(tok), "exchangeType": 1}
                    self._rev_token_map[str(tok)] = s
            return mapped, unmapped
        return {}, list(symbols)

    def prepare(self, symbols: List[str], refresh_cache: bool = False) -> Tuple[List[str], List[str]]:
        mapped, unmapped = self.map_instruments(symbols)
        return sorted(mapped.keys()), unmapped

    def fetch_ohlcv(
        self,
        symbol: str,
        timeframe: str,
        lookback_days: int,
        refresh_cache: bool = False,
        asof: Optional[dt.datetime] = None,
    ) -> pd.DataFrame:
        if self._provider is None:
            raise ProviderError("AngelOneProvider historical backend is not configured")
        return self._provider.fetch_ohlcv(symbol, timeframe, lookback_days, refresh_cache=refresh_cache, asof=asof)

    def _send_subscribe_batch(self, batch: Sequence[Dict[str, Any]]) -> None:
        if self._ws_client is None:
            raise ProviderError("SmartWebSocketV2 client not attached")
        tokens = [str(item.get("instrument_token") or item.get("token")) for item in batch]
        self._ws_client.subscribe("tc-corr", 2, [{"exchangeType": 1, "tokens": tokens}])

    def _send_unsubscribe_batch(self, batch: Sequence[Dict[str, Any]]) -> None:
        if self._ws_client is None:
            return None
        tokens = [str(item.get("instrument_token") or item.get("token")) for item in batch]
        self._ws_client.unsubscribe("tc-corr", 2, [{"exchangeType": 1, "tokens": tokens}])

    def _open_connection(self) -> None:
        if self._ws_client is None:
            raise ProviderError("SmartWebSocketV2 client not attached")
        self._ws_client.connect()

    def _close_connection(self) -> None:
        if self._ws_client is not None and hasattr(self._ws_client, "close_connection"):
            self._ws_client.close_connection()

    def _send_heartbeat(self) -> bool:
        if self._ws_client is not None and hasattr(self._ws_client, "ping"):
            return bool(self._ws_client.ping())
        return self._health.connected

    def normalize_tick(
        self,
        raw_payload: Dict[str, Any],
        receive_ts: Optional[dt.datetime] = None,
    ) -> NormalizedTick:
        tok = str(raw_payload.get("token") or raw_payload.get("instrument_token") or "").strip()
        sym = str(raw_payload.get("symbol") or self._rev_token_map.get(tok, "")).strip().upper()
        raw_ltp = raw_payload.get("last_traded_price", raw_payload.get("ltp"))
        if raw_ltp is None:
            raise ValueError("missing_ltp")
        ltp = float(raw_ltp)
        # SmartWebSocketV2 integer payloads are in paise when > 0 and flagged or int
        if isinstance(raw_ltp, int) and raw_payload.get("price_in_paise", True):
            ltp = ltp / 100.0
        raw_ts = raw_payload.get("exchange_timestamp")
        if raw_ts is None:
            raise ValueError("missing_exchange_timestamp")
        if isinstance(raw_ts, (int, float)):
            ex_ts = dt.datetime.fromtimestamp(float(raw_ts) / 1000.0, tz=UTC).astimezone(IST)
        else:
            ex_ts = dt.datetime.fromisoformat(str(raw_ts))
            if ex_ts.tzinfo is None:
                ex_ts = ex_ts.replace(tzinfo=IST)
        rx_ts = (receive_ts or dt.datetime.now(IST))
        if rx_ts.tzinfo is None:
            rx_ts = rx_ts.replace(tzinfo=IST)

        ltq_raw = raw_payload.get("last_traded_quantity", raw_payload.get("ltq"))
        vol_raw = raw_payload.get("volume_trade_for_the_day", raw_payload.get("volume"))
        ex_type = int(raw_payload.get("exchange_type", 1))
        exchange = "NFO" if ex_type == 2 else "NSE"
        return NormalizedTick(
            exchange=exchange,
            symbol=sym,
            instrument_token=tok,
            last_price=ltp,
            last_quantity=int(ltq_raw) if ltq_raw is not None else None,
            cumulative_volume=int(vol_raw) if vol_raw is not None else None,
            exchange_timestamp=ex_ts,
            receive_timestamp=rx_ts,
            provider_meta={"provider": self.name, "mode": raw_payload.get("subscription_mode", 2)},
        )


class KotakNeoProvider(LiveMarketDataAdapter):
    """Kotak Neo Trade API (`kotakneoapi` / `NeoAPI`) adapter.

    Verified limits:
    - 2-step TOTP handshake (`totp_login` -> `totp_validate(mpin)`)
    - max_connections = 5 concurrent WebSocket sessions per account
    Unverified / isolated behind adapter:
    - Exact SFeed per-call batch cap (isolated as conservative `max_batch_size = 100`)
    - Historical OHLCV REST support (isolated; raises NotImplementedError unless backend injected)
    """

    name = "kotak_neo"
    max_batch_size = 100
    max_connections = 5

    def __init__(
        self,
        client: Optional[Any] = None,
        sfeed: Optional[Any] = None,
        instrument_map: Optional[Dict[str, str]] = None,
        historical_fn: Optional[Callable[..., pd.DataFrame]] = None,
        **kwargs: Any,
    ) -> None:
        super().__init__(**kwargs)
        self._client = client
        self._sfeed = sfeed
        self._instrument_map: Dict[str, str] = {str(k).upper(): str(v) for k, v in (instrument_map or {}).items()}
        self._rev_map: Dict[str, str] = {str(v): k for k, v in self._instrument_map.items()}
        self._historical_fn = historical_fn
        self._access_token: Optional[str] = None
        self._neo_fin_key: Optional[str] = None

    def _load_credentials(self) -> Tuple[str, str, str, str, str]:
        consumer_key = os.environ.get("KOTAK_CONSUMER_KEY", "").strip()
        mobile = os.environ.get("KOTAK_MOBILE", "").strip()
        ucc = os.environ.get("KOTAK_UCC", "").strip()
        mpin = os.environ.get("KOTAK_MPIN", "").strip()
        totp_secret = os.environ.get("KOTAK_TOTP_SECRET", "").strip()
        missing = [
            name
            for name, val in (
                ("KOTAK_CONSUMER_KEY", consumer_key),
                ("KOTAK_MOBILE", mobile),
                ("KOTAK_UCC", ucc),
                ("KOTAK_MPIN", mpin),
                ("KOTAK_TOTP_SECRET", totp_secret),
            )
            if not val
        ]
        if missing:
            raise AuthenticationError(f"Missing Kotak Neo credentials: {', '.join(missing)}")
        for sec in (consumer_key, mobile, ucc, mpin, totp_secret):
            register_secret(sec)
        return consumer_key, mobile, ucc, mpin, totp_secret

    def authenticate(self) -> bool:
        consumer_key, mobile, ucc, mpin, totp_secret = self._load_credentials()
        totp_code = _totp_now(totp_secret)
        register_secret(totp_code)

        if self._client is None:
            try:
                from neo_api_client import NeoAPI
            except ImportError as exc:
                raise AuthenticationError("kotakneoapi / neo_api_client is not installed") from exc
            self._client = NeoAPI(environment="prod", consumer_key=consumer_key)

        self._client.totp_login(mobilenumber=mobile, ucc=ucc, totp=totp_code)
        res = self._client.totp_validate(mpin=mpin)
        if isinstance(res, dict):
            data = res.get("data") if isinstance(res.get("data"), dict) else res
            self._access_token = str(data.get("token") or data.get("access_token") or "")
            self._neo_fin_key = str(data.get("sid") or data.get("neo_fin_key") or "")
            register_secret(self._access_token)
            register_secret(self._neo_fin_key)
        install_secret_redaction_filter()
        if not self._access_token:
            with self._lock:
                self._health.authenticated = False
                self._health.last_error = "missing_access_token"
            return False
        with self._lock:
            self._health.authenticated = True
            self._health.last_error = None
        return True

    def refresh_auth(self) -> bool:
        return self.authenticate()

    def map_instruments(self, symbols: Sequence[str]) -> Tuple[Dict[str, Dict[str, Any]], List[str]]:
        mapped: Dict[str, Dict[str, Any]] = {}
        unmapped: List[str] = []
        for s in symbols:
            su = str(s).strip().upper()
            tok = self._instrument_map.get(su)
            if tok:
                mapped[su] = {"instrument_token": str(tok), "exchange_segment": "nse_cm", "symbol": su}
                self._rev_map[str(tok)] = su
            else:
                unmapped.append(su)
        return mapped, unmapped

    def prepare(self, symbols: List[str], refresh_cache: bool = False) -> Tuple[List[str], List[str]]:
        mapped, unmapped = self.map_instruments(symbols)
        return sorted(mapped.keys()), unmapped

    def fetch_ohlcv(
        self,
        symbol: str,
        timeframe: str,
        lookback_days: int,
        refresh_cache: bool = False,
        asof: Optional[dt.datetime] = None,
    ) -> pd.DataFrame:
        if self._historical_fn is not None:
            return self._historical_fn(symbol, timeframe, lookback_days, refresh_cache=refresh_cache, asof=asof)
        raise NotImplementedError("Kotak Neo historical OHLCV is isolated/unverified; use YFinanceProvider or AngelOneProvider")

    def _get_sfeed(self) -> Any:
        if self._sfeed is not None:
            return self._sfeed
        if self._client is not None and hasattr(self._client, "sfeed"):
            return self._client.sfeed
        raise ProviderError("Kotak Neo SFeed client not attached")

    def _send_subscribe_batch(self, batch: Sequence[Dict[str, Any]]) -> None:
        feed = self._get_sfeed()
        tokens = [
            {"instrument_token": str(item["instrument_token"]), "exchange_segment": str(item.get("exchange_segment", "nse_cm"))}
            for item in batch
        ]
        feed.subscribe(instrument_tokens=tokens)

    def _send_unsubscribe_batch(self, batch: Sequence[Dict[str, Any]]) -> None:
        feed = self._get_sfeed()
        tokens = [
            {"instrument_token": str(item["instrument_token"]), "exchange_segment": str(item.get("exchange_segment", "nse_cm"))}
            for item in batch
        ]
        if hasattr(feed, "un_subscribe"):
            feed.un_subscribe(instrument_tokens=tokens)
        elif hasattr(feed, "unsubscribe"):
            feed.unsubscribe(instrument_tokens=tokens)

    def _open_connection(self) -> None:
        feed = self._get_sfeed()
        if hasattr(feed, "connect"):
            feed.connect()

    def _close_connection(self) -> None:
        feed = self._get_sfeed()
        if hasattr(feed, "close"):
            feed.close()

    def _send_heartbeat(self) -> bool:
        feed = self._get_sfeed()
        if hasattr(feed, "ping"):
            return bool(feed.ping())
        return self._health.connected

    def normalize_tick(
        self,
        raw_payload: Dict[str, Any],
        receive_ts: Optional[dt.datetime] = None,
    ) -> NormalizedTick:
        tok = str(raw_payload.get("tk") or raw_payload.get("instrument_token") or "").strip()
        sym = str(raw_payload.get("ts") or raw_payload.get("symbol") or self._rev_map.get(tok, "")).strip().upper()
        # Kotak SFeed trading symbol often looks like "RELIANCE-EQ"
        if sym.endswith("-EQ"):
            sym = sym[:-3]
        raw_ltp = raw_payload.get("ltp")
        if raw_ltp is None:
            raise ValueError("missing_ltp")
        ltp = float(raw_ltp)

        raw_ts = raw_payload.get("ltt") or raw_payload.get("ft") or raw_payload.get("exchange_timestamp")
        if raw_ts is None:
            raise ValueError("missing_exchange_timestamp")
        if isinstance(raw_ts, (int, float)):
            ex_ts = dt.datetime.fromtimestamp(float(raw_ts), tz=UTC).astimezone(IST)
        else:
            s_ts = str(raw_ts).strip()
            try:
                ex_ts = dt.datetime.fromisoformat(s_ts)
            except ValueError:
                ex_ts = dt.datetime.strptime(s_ts, "%d/%m/%Y %H:%M:%S")
            if ex_ts.tzinfo is None:
                ex_ts = ex_ts.replace(tzinfo=IST)

        rx_ts = receive_ts or dt.datetime.now(IST)
        if rx_ts.tzinfo is None:
            rx_ts = rx_ts.replace(tzinfo=IST)

        ltq_raw = raw_payload.get("ltq")
        vol_raw = raw_payload.get("v")
        seg = str(raw_payload.get("e") or "nse_cm").lower()
        exchange = "NFO" if "fo" in seg else "NSE"
        return NormalizedTick(
            exchange=exchange,
            symbol=sym,
            instrument_token=tok,
            last_price=ltp,
            last_quantity=int(ltq_raw) if ltq_raw is not None else None,
            cumulative_volume=int(vol_raw) if vol_raw is not None else None,
            exchange_timestamp=ex_ts,
            receive_timestamp=rx_ts,
            provider_meta={"provider": self.name, "exchange_segment": seg},
        )


def select_provider(
    provider_name: Optional[str] = None,
    cache_dir: Optional[Path] = None,
    **kwargs: Any,
) -> MarketDataProvider:
    """Config-driven single-provider selector (no automatic failover)."""
    chosen = (provider_name or os.environ.get("MARKET_DATA_PROVIDER", "yfinance")).strip().lower()
    cdir = Path(cache_dir or "cache")
    if chosen in ("yfinance", "yahoo", "historical"):
        return YFinanceProvider(cache_dir=cdir, **kwargs)
    if chosen in ("angelone", "angel"):
        return AngelOneLiveAdapter(provider=AngelOneProvider(cache_dir=cdir), **kwargs)
    if chosen in ("kotak_neo", "kotak", "neo"):
        return KotakNeoProvider(**kwargs)
    raise ValueError(f"Unknown market data provider: {chosen}")
