FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    ADMIN_HOST=0.0.0.0 \
    ADMIN_PORT=8080

WORKDIR /app

COPY requirements-ci.txt /app/requirements-ci.txt
RUN pip install --no-cache-dir -r /app/requirements-ci.txt

COPY admin_realtime.py market_data_layer.py providers.py screener.py screener_backtest.py snapshot_pipeline.py instrument_master.py observability.py nse_holidays.json live_universe_config.json /app/

RUN useradd --create-home --shell /bin/bash appuser && chown -R appuser:appuser /app
USER appuser

EXPOSE 8080
STOPSIGNAL SIGTERM

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD python -c "import urllib.request, sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8080/healthz', timeout=3).status == 200 else 1)"

CMD ["python", "admin_realtime.py"]
