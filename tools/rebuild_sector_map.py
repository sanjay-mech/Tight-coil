"""Build a clean 3-tier (sector -> industry -> sub_industry) docs/data/sector/sector_map.json
using existing symbol metadata + official NSE Indices CSVs (niftyindices.com).
"""
from __future__ import annotations

import csv
import io
import json
from pathlib import Path
from typing import Dict, Tuple

import requests

NIFTY_CSVS = [
    "https://www.niftyindices.com/IndexConstituent/ind_niftytotalmarket_list.csv",
    "https://www.niftyindices.com/IndexConstituent/ind_niftymicrocap250_list.csv",
]

# Official NSE thematic/sectoral overlays (verified live against niftyindices.com)
# Applied in order after base industry classification so official index membership wins.
NSE_OVERLAY_CSVS = [
    ("https://www.niftyindices.com/IndexConstituent/ind_niftychemicals_list.csv", "Chemicals & Specialty", "Materials", "Chemicals"),
    ("https://www.niftyindices.com/IndexConstituent/ind_niftycapitalmarkets_list.csv", "Financial Services & Capital Markets", "Financials", "Capital Markets"),
    ("https://www.niftyindices.com/IndexConstituent/ind_niftyindiatourism_list.csv", "Travel & Hospitality", "Consumer", "India Tourism"),
    ("https://www.niftyindices.com/IndexConstituent/ind_niftyindiadefence_list.csv", "Aerospace & Defence", "Industrials", "India Defence"),
]

# Curated trader-oriented Sector -> Industry -> Sub-sector overlay (applied after NSE CSVs)
# Keeps granular sub-sectors clean (e.g. API & CDMO, EMS, Defence electronics, Shipyards, Fluorochemicals)
CURATED_SUBSECTORS: Dict[str, Tuple[str, str, str]] = {}


def _reg(industry: str, sector: str, sub: str, *symbols: str) -> None:
    for s in symbols:
        CURATED_SUBSECTORS[s.upper()] = (industry, sector, sub)


# Pharma & Healthcare
_reg("Pharma & Healthcare", "Pharma & Health", "API & CDMO",
     "COHANCE", "SYMBIOTEC", "AARTIPHARM", "LAURUSLABS", "DIVISLAB", "NEULANDLAB", "SOLARA", "PPLPHARMA", "SAILIFE", "BAJAJHCARE")
_reg("Pharma & Healthcare", "Pharma & Health", "Big pharma",
     "GLENMARK", "APLLTD", "SUNPHARMA", "CIPLA", "DRREDDY", "LUPIN", "TORNTPHARM", "AUROPHARMA", "ZYDUSLIFE", "ALKEM")
_reg("Pharma & Healthcare", "Pharma & Health", "Mid & small formulations",
     "AKUMS", "SYNCOMF", "RUBICON", "JUBLPHARMA", "ENCUBE", "INTEGRIS", "SHILPAMED")
_reg("Hospitals & Diagnostics", "Pharma & Health", "Hospitals & diagnostics",
     "PARASHLTH", "POLYMED", "HCG", "APOLLOHOSP", "MAXHEALTH", "FORTIS", "MEDANTA", "KIMS", "NARAYANA", "LALPATHLAB", "METROPOLIS", "YATHARTH")

# Textiles & Apparel
_reg("Textiles & Apparel", "Consumer", "Garment exporters",
     "GOKEX", "PGIL", "SBC", "SPAL", "STYLEBAAZA")
_reg("Textiles & Apparel", "Consumer", "Home textiles",
     "ICIL", "TRIDENT", "WELSPUNLIV")
_reg("Textiles & Apparel", "Consumer", "Yarn & fabrics",
     "FILATEX", "KPRMILL", "ARVIND", "KITEX", "VTL")

# Electronics & EMS
_reg("Electronics & EMS", "Industrials", "Electronics makers (EMS)",
     "AVALON", "CENTUM", "CYIENTDLM", "TEMPSENS", "KAYNES", "SYRMA", "DIXON", "PGEL")

# Industrial Products & Machinery
_reg("Industrial Products & Machinery", "Industrials", "Precision & aerospace parts",
     "ZETWERK", "MTARTECH", "KRISHNADEF", "AZAD", "AEROFLEX")
_reg("Industrial Products & Machinery", "Industrials", "Process plant & equipment",
     "SETL", "GMMPFAUDLR", "INOXINDIA", "MONOMARK", "SFCTECH")
_reg("Industrial Products & Machinery", "Industrials", "Castings & forgings",
     "INDOMIM", "PTCIL", "HAPPYFORGE", "NELCAST")
_reg("Industrial Products & Machinery", "Industrials", "Industrial machinery",
     "DIACABS", "GREAVESCOT", "MACPOWER")

# Electrical Equipment & Cables
_reg("Electrical Equipment & Cables", "Industrials", "Electrical equipment & cables",
     "HEGRAPHITE", "TMCINDIA", "BLSPOLY", "ABB", "SIEMENS", "CGPOWER", "CUMMINSIND", "POLYCAB", "KEI", "APARINDS", "HAVELLS")

# Auto & Auto Parts
_reg("Automobiles & Auto Components", "Consumer", "Auto electricals, lights & batteries",
     "DHOOTTRANS", "SEDEMAC", "MINDACORP", "ATHERENERG", "UNOMINDA", "LUMAXTECH", "EXIDEIND", "ARE&M")
_reg("Automobiles & Auto Components", "Consumer", "Auto forgings & castings",
     "RKFORGE", "SANSERA", "CRAFTSMAN", "BHARATFORG", "NRBBEARING", "SHRIPISTON", "MILEGEARS")
_reg("Automobiles & Auto Components", "Consumer", "Body, glass & interiors",
     "BELRISE", "SJS", "JBMA", "CARRARO", "FORCEMOT", "ASAHIINDIA")

# Defence & Aerospace
_reg("Aerospace & Defence", "Industrials", "Defence electronics",
     "TONBO", "IDEAFORGE", "PARAS", "DATAPATTNS", "ASTRAMICRO", "BEL", "ZENTEC")
_reg("Aerospace & Defence", "Industrials", "Aircraft, missiles & explosives",
     "BEML", "HAL", "BDL", "SOLARINDS", "MIDHANI", "DYNAMATECH", "APOLLO", "AXISCADES", "UNIMECH")
_reg("Aerospace & Defence", "Industrials", "Shipyards",
     "GRSE", "MAZDOCK", "COCHINSHIP")

# Chemicals
_reg("Chemicals & Specialty", "Materials", "Fluorochemicals",
     "NAVINFLUOR", "FLUOROCHEM", "SRF")
_reg("Chemicals & Specialty", "Materials", "Specialty chemicals",
     "AETHER", "JUBLINGREA", "SUDEEPPHRM", "CHEMPLASTS", "FINEORG", "SHAILY", "PRIVISCL", "ACUTAAS", "PIDILITIND", "ACI", "GSPCROP")
_reg("Chemicals & Specialty", "Materials", "Fertilisers",
     "COROMANDEL", "PARADEEP", "KRISHANA")

# Power & Rail (prevent substring false matches on "systems")
_reg("Consumer Durables & Lifestyle", "Consumer", "Consumer Durables", "LGEINDIA")
_reg("Electrical Equipment & Cables", "Industrials", "Electrical equipment & cables", "TDPOWERSYS")
_reg("Industrial Products & Machinery", "Industrials", "Rail & rolling stock", "TITAGARH")
_reg("Power & Utilities", "Utilities", "Solar", "UTLSOLAR")

# REITs (only 2 unmapped liquid symbols >= 10 Cr/day)
_reg("Real Estate", "Real Estate", "REITs", "BIRET", "EMBASSY")

# Recent IPOs & IT stocks from Sector Desk audit
_reg("IT & Software Services", "IT", "IT Services", "IVALUE", "SAKSOFT", "EMUDHRA", "CYIENT", "ARMEE")
_reg("Consumer Retail & Services", "Consumer", "Consumer Services", "PRISMOYO", "TRAVELPLUS")
_reg("Consumer Durables & Lifestyle", "Consumer", "Consumer Durables", "ATOMBERG")
_reg("Metals & Mining", "Materials", "Metals & Mining", "GUJVICTORY")

# Financials (NBFCs & Capital Markets)
_reg("NBFCs & Lenders", "Financials", "NBFCs & lenders",
     "FIBE", "INCRDFIN", "BAJFINANCE", "BAJAJFINSV", "CHOLAFIN", "SHRIRAMFIN", "MUTHOOTFIN", "MANAPPURAM", "JIOFIN")
_reg("Financial Services & Capital Markets", "Financials", "Capital markets",
     "EDELALTS", "BSE", "CDSL", "CAMS", "MCX", "ANGELONE", "MOTILALOFS", "KFINTECH", "360ONE", "HDFCAMC", "NAM-INDIA")

# Canonical (industry, sector) mapping for all granular labels in sector_map.json
CANONICAL_MAP: Dict[str, Tuple[str, str]] = {
    # Textiles & Apparel
    "Apparel": ("Textiles & Apparel", "Consumer"),
    "Apparel Retail": ("Textiles & Apparel", "Consumer"),
    "Textiles": ("Textiles & Apparel", "Consumer"),
    "Textile Manufacturing": ("Textiles & Apparel", "Consumer"),
    # Auto
    "Auto": ("Automobiles & Auto Components", "Consumer"),
    "Auto Parts": ("Automobiles & Auto Components", "Consumer"),
    "Automobile And Auto Components": ("Automobiles & Auto Components", "Consumer"),
    # Consumer / Retail / Hospitality / Media
    "Consumer": ("Consumer Durables & Lifestyle", "Consumer"),
    "Consumer Durables": ("Consumer Durables & Lifestyle", "Consumer"),
    "Luxury Goods": ("Consumer Durables & Lifestyle", "Consumer"),
    "Waves": ("Consumer Durables & Lifestyle", "Consumer"),
    "Specialty Retail": ("Consumer Retail & Services", "Consumer"),
    "Internet Retail": ("Consumer Retail & Services", "Consumer"),
    "Consumer Services": ("Consumer Retail & Services", "Consumer"),
    "Services": ("Transportation & Logistics", "Industrials"),
    "Lodging": ("Travel & Hospitality", "Consumer"),
    "Resorts & Casinos": ("Travel & Hospitality", "Consumer"),
    "Travel Services": ("Travel & Hospitality", "Consumer"),
    "India Tourism": ("Travel & Hospitality", "Consumer"),
    "Entertainment": ("Media & Entertainment", "Consumer"),
    "Media": ("Media & Entertainment", "Consumer"),
    "Media Entertainment & Publication": ("Media & Entertainment", "Consumer"),
    # FMCG
    "FMCG": ("FMCG & Packaged Foods", "FMCG"),
    "Fast Moving Consumer Goods": ("FMCG & Packaged Foods", "FMCG"),
    "Beverages - Non-Alcoholic": ("FMCG & Packaged Foods", "FMCG"),
    "Confectioners": ("FMCG & Packaged Foods", "FMCG"),
    "Farm Products": ("FMCG & Packaged Foods", "FMCG"),
    "Household & Personal Products": ("FMCG & Packaged Foods", "FMCG"),
    "Packaged Foods": ("FMCG & Packaged Foods", "FMCG"),
    # Financials
    "Bank": ("Banking", "Financials"),
    "Banks - Regional": ("Banking", "Financials"),
    "Private Bank": ("Banking", "Financials"),
    "PSU Bank": ("Banking", "Financials"),
    "Asset Management": ("Financial Services & Capital Markets", "Financials"),
    "Capital Markets": ("Financial Services & Capital Markets", "Financials"),
    "Credit Services": ("Financial Services & Capital Markets", "Financials"),
    "Financial Services": ("Financial Services & Capital Markets", "Financials"),
    "Financials": ("Financial Services & Capital Markets", "Financials"),
    "MidSmall Financial Services": ("Financial Services & Capital Markets", "Financials"),
    # Pharma & Healthcare
    "Pharma": ("Pharma & Healthcare", "Pharma & Health"),
    "Pharma & Health": ("Pharma & Healthcare", "Pharma & Health"),
    "Drug Manufacturers - Specialty & Generic": ("Pharma & Healthcare", "Pharma & Health"),
    "Biotechnology": ("Pharma & Healthcare", "Pharma & Health"),
    "Healthcare": ("Pharma & Healthcare", "Pharma & Health"),
    "Healthcare Plans": ("Pharma & Healthcare", "Pharma & Health"),
    "MidSmall Healthcare": ("Pharma & Healthcare", "Pharma & Health"),
    "Medical Care Facilities": ("Hospitals & Medical Devices", "Pharma & Health"),
    "Medical Devices": ("Hospitals & Medical Devices", "Pharma & Health"),
    "Medical Instruments & Supplies": ("Hospitals & Medical Devices", "Pharma & Health"),
    # Industrials & Defence
    "Aerospace & Defense": ("Aerospace & Defence", "Industrials"),
    "Defence & aerospace": ("Aerospace & Defence", "Industrials"),
    "India Defence": ("Aerospace & Defence", "Industrials"),
    "Capital Goods": ("Capital Goods & Machinery", "Industrials"),
    "Electrical Equipment & Parts": ("Capital Goods & Machinery", "Industrials"),
    "Industrial machinery": ("Capital Goods & Machinery", "Industrials"),
    "Specialty Industrial Machinery": ("Capital Goods & Machinery", "Industrials"),
    "Scientific & Technical Instruments": ("Capital Goods & Machinery", "Industrials"),
    "Semiconductor Equipment & Materials": ("Capital Goods & Machinery", "Industrials"),
    "Metal Fabrication": ("Metal Fabrication & Engineering", "Industrials"),
    "Pollution & Treatment Controls": ("Capital Goods & Machinery", "Industrials"),
    "Building Products & Equipment": ("Infrastructure & Construction", "Industrials"),
    "Construction": ("Infrastructure & Construction", "Industrials"),
    "Engineering & Construction": ("Infrastructure & Construction", "Industrials"),
    "Infrastructure": ("Infrastructure & Construction", "Industrials"),
    "Infrastructure Operations": ("Infrastructure & Construction", "Industrials"),
    "India Railways PSU": ("Infrastructure & Construction", "Industrials"),
    "India Infrastructure & Logistics": ("Transportation & Logistics", "Industrials"),
    "Integrated Freight & Logistics": ("Transportation & Logistics", "Industrials"),
    "Transportation & Logistics": ("Transportation & Logistics", "Industrials"),
    "Trucking": ("Transportation & Logistics", "Industrials"),
    "Conglomerates": ("Diversified Industrials", "Industrials"),
    "Diversified": ("Diversified Industrials", "Industrials"),
    "Industrials": ("Diversified Industrials", "Industrials"),
    "Rental & Leasing Services": ("Diversified Industrials", "Industrials"),
    "Specialty Business Services": ("IT & Software Services", "IT"),
    # Materials & Chemicals
    "Chemicals": ("Chemicals & Specialty", "Materials"),
    "Specialty Chemicals": ("Chemicals & Specialty", "Materials"),
    "Specialty chemicals": ("Chemicals & Specialty", "Materials"),
    "Agricultural Inputs": ("Agri Inputs & Fertilizers", "Materials"),
    "Aluminum": ("Metals & Mining", "Materials"),
    "Gold": ("Metals & Mining", "Materials"),
    "Metal": ("Metals & Mining", "Materials"),
    "Metals & Mining": ("Metals & Mining", "Materials"),
    "Steel": ("Metals & Mining", "Materials"),
    "Cement": ("Cement & Construction Materials", "Materials"),
    "Construction Materials": ("Cement & Construction Materials", "Materials"),
    "Forest Materials": ("Paper & Packaging", "Materials"),
    "Packaging & Containers": ("Paper & Packaging", "Materials"),
    "Paper & Paper Products": ("Paper & Packaging", "Materials"),
    "Materials": ("Diversified Materials", "Materials"),
    # IT & Telecom
    "IT": ("IT & Software Services", "IT"),
    "Information Technology": ("IT & Software Services", "IT"),
    "Information Technology Services": ("IT & Software Services", "IT"),
    "Software - Application": ("IT & Software Services", "IT"),
    "Software - Infrastructure": ("IT & Software Services", "IT"),
    "India Internet": ("IT & Software Services", "IT"),
    "Electronics & Computer Distribution": ("IT & Software Services", "IT"),
    "MidSmall IT & Telecom": ("IT & Software Services", "IT"),
    "–": ("IT & Software Services", "IT"),
    "Communication Equipment": ("Telecom & Equipment", "Telecom"),
    "Telecom": ("Telecom & Equipment", "Telecom"),
    "Telecom Services": ("Telecom & Equipment", "Telecom"),
    "Telecommunication": ("Telecom & Equipment", "Telecom"),
    # Energy & Utilities
    "Energy": ("Oil, Gas & Fuels", "Energy"),
    "Oil & Gas": ("Oil, Gas & Fuels", "Energy"),
    "Oil & Gas E&P": ("Oil, Gas & Fuels", "Energy"),
    "Oil & Gas Midstream": ("Oil, Gas & Fuels", "Energy"),
    "Oil & Gas Refining & Marketing": ("Oil, Gas & Fuels", "Energy"),
    "Oil Gas & Consumable Fuels": ("Oil, Gas & Fuels", "Energy"),
    "Thermal Coal": ("Oil, Gas & Fuels", "Energy"),
    "Power": ("Power & Utilities", "Utilities"),
    "Solar": ("Power & Utilities", "Utilities"),
    "Utilities": ("Power & Utilities", "Utilities"),
    "Utilities - Regulated Gas": ("Power & Utilities", "Utilities"),
    "Utilities - Renewable": ("Power & Utilities", "Utilities"),
    # Real Estate
    "Real Estate": ("Real Estate", "Real Estate"),
    "Real Estate - Development": ("Real Estate", "Real Estate"),
    "Realty": ("Real Estate", "Real Estate"),
    "Reits & Realty": ("Real Estate", "Real Estate"),
}

NSE_IND_FALLBACK: Dict[str, Tuple[str, str]] = {
    "Textiles": ("Textiles & Apparel", "Consumer"),
    "Automobile and Auto Components": ("Automobiles & Auto Components", "Consumer"),
    "Financial Services": ("Financial Services & Capital Markets", "Financials"),
    "Healthcare": ("Pharma & Healthcare", "Pharma & Health"),
    "Chemicals": ("Chemicals & Specialty", "Materials"),
    "Capital Goods": ("Capital Goods & Machinery", "Industrials"),
    "Information Technology": ("IT & Software Services", "IT"),
    "Fast Moving Consumer Goods": ("FMCG & Packaged Foods", "FMCG"),
    "Consumer Durables": ("Consumer Durables & Lifestyle", "Consumer"),
    "Consumer Services": ("Consumer Retail & Services", "Consumer"),
    "Metals & Mining": ("Metals & Mining", "Materials"),
    "Oil Gas & Consumable Fuels": ("Oil, Gas & Fuels", "Energy"),
    "Power": ("Power & Utilities", "Utilities"),
    "Realty": ("Real Estate", "Real Estate"),
    "Telecommunication": ("Telecom & Equipment", "Telecom"),
    "Construction": ("Infrastructure & Construction", "Industrials"),
    "Construction Materials": ("Cement & Construction Materials", "Materials"),
    "Media Entertainment & Publication": ("Media & Entertainment", "Consumer"),
    "Services": ("Transportation & Logistics", "Industrials"),
}

SUB_NORMALIZE: Dict[str, str] = {
    "Specialty chemicals": "Specialty Chemicals",
    "Defence & aerospace": "Aerospace & Defense",
    "Industrial machinery": "Industrial Machinery",
    "–": "IT Services",
}


def fetch_nse_nifty_sectors() -> Tuple[Dict[str, Tuple[str, str]], Dict[str, Tuple[str, str, str]]]:
    """Fetch official NSE Industry map (Symbol -> (industry, company_name)) and thematic overlays."""
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        "Accept": "*/*",
    }
    sym_to_nse_ind: Dict[str, Tuple[str, str]] = {}
    for url in NIFTY_CSVS:
        try:
            r = requests.get(url, headers=headers, timeout=15)
            if not r.ok or "Symbol" not in r.text[:400]:
                continue
            for row in csv.DictReader(io.StringIO(r.text)):
                sym = str(row.get("Symbol") or "").strip().upper()
                ind = str(row.get("Industry") or "").strip()
                cname = str(row.get("Company Name") or "").strip()
                if sym and ind and sym not in sym_to_nse_ind:
                    sym_to_nse_ind[sym] = (ind, cname)
        except Exception:
            continue

    overlays: Dict[str, Tuple[str, str, str]] = {}
    for url, canon_ind, canon_sec, sub_label in NSE_OVERLAY_CSVS:
        try:
            r = requests.get(url, headers=headers, timeout=15)
            if not r.ok or "Symbol" not in r.text[:400]:
                continue
            for row in csv.DictReader(io.StringIO(r.text)):
                sym = str(row.get("Symbol") or "").strip().upper()
                if sym:
                    overlays[sym] = (canon_ind, canon_sec, sub_label)
        except Exception:
            continue
    return sym_to_nse_ind, overlays


def _refine_from_nse_name(sym: str, nse_ind: str, cname: str, canon_ind: str, canon_sec: str, sub: str) -> Tuple[str, str, str]:
    """Narrow overly broad NSE industries using official NSE Company Name keywords."""
    nm = cname.lower()
    if nse_ind == "Consumer Services" and any(k in nm for k in ("hotel", "resort", "palace", "hospitality", "aviation", "airlines", "indigo", "tour", "travel")):
        return "Travel & Hospitality", "Consumer", "Hotels & Hospitality"
    if nse_ind == "Services" and any(k in nm for k in ("shipping", "logistics", "express", "port", "cargo", "freight", "courier", "transport", "warehouse", "container")):
        return "Transportation & Logistics", "Industrials", "Logistics & Shipping"
    if any(k in nm for k in ("defence", "defense", "aeronautic", "aerospace", "munitions", "missile", "shipbuilder", "shipyard")):
        return "Aerospace & Defence", "Industrials", "Aerospace & Defense"
    if nse_ind == "Healthcare" and any(k in nm for k in ("pharma", "pharmaceutical", "biocon", "bioscience", "laborator", "drug", "lifescience", "life science")):
        return "Pharma & Healthcare", "Pharma & Health", "Pharma"
    if nse_ind == "Healthcare" and any(k in nm for k in ("hospital", "healthcare", "diagnostic", "clinic", "medical", "health care")):
        return "Pharma & Healthcare", "Pharma & Health", "Healthcare"
    if any(k in nm for k in ("electronics", "electroplast", "semiconductor", "syrma sgs", "kaynes tech", "avalon tech", "dixon tech")) and "lg electronics" not in nm:
        if nse_ind in ("Capital Goods", "Consumer Durables", ""):
            return "Electronics & EMS", "Industrials", "Electronics & EMS"
    return canon_ind, canon_sec, sub


def rebuild(root: Path) -> Dict[str, int]:
    sm_path = root / "docs" / "data" / "sector" / "sector_map.json"
    sm = json.loads(sm_path.read_text(encoding="utf-8"))
    old_syms = sm.get("symbols") or {}
    nse_map, overlays = fetch_nse_nifty_sectors()

    new_syms: Dict[str, Dict[str, str]] = {}
    industries_parent: Dict[str, str] = {}
    sub_industries_parent: Dict[str, str] = {}
    overlay_hits = 0
    curated_hits = 0

    # Ensure curated symbols are present even if they are brand-new IPOs not yet in old_syms
    all_syms = sorted(set(old_syms.keys()) | set(CURATED_SUBSECTORS.keys()))
    for sym in all_syms:
        meta = old_syms.get(sym) or {}
        raw_ind = str((meta or {}).get("industry") or "").strip()
        raw_sec = str((meta or {}).get("sector") or "").strip()
        raw_sub = str((meta or {}).get("sub_industry") or "").strip()
        sub = SUB_NORMALIZE.get(raw_sub or raw_ind, raw_sub or raw_ind)

        nse_ind, cname = nse_map.get(sym, ("", ""))

        # 1. Curated trader sub-sector overlay wins first (most specific)
        if sym in CURATED_SUBSECTORS:
            canon_ind, canon_sec, sub = CURATED_SUBSECTORS[sym]
            curated_hits += 1
        # 2. Official NSE thematic index overlay wins next (e.g. Nifty India Defence 22 stocks)
        elif sym in overlays:
            canon_ind, canon_sec, sub = overlays[sym]
            overlay_hits += 1
        elif raw_ind in CANONICAL_MAP:
            canon_ind, canon_sec = CANONICAL_MAP[raw_ind]
        elif raw_sub in CANONICAL_MAP:
            canon_ind, canon_sec = CANONICAL_MAP[raw_sub]
        elif nse_ind in NSE_IND_FALLBACK:
            canon_ind, canon_sec = NSE_IND_FALLBACK[nse_ind]
            if not sub or sub == "Other":
                sub = nse_ind
        elif raw_ind and raw_ind != "Other":
            canon_ind = raw_ind
            canon_sec = raw_sec or "Other"
        else:
            canon_ind = "Other"
            canon_sec = "Other"
            sub = "Other"

        # 2. Refine broad NSE buckets (only when not already assigned by curated/thematic overlay)
        if sym not in CURATED_SUBSECTORS and sym not in overlays and (nse_ind or cname):
            canon_ind, canon_sec, sub = _refine_from_nse_name(sym, nse_ind, cname, canon_ind, canon_sec, sub)

        # 3. Ensure Transportation & Logistics for known Services misclassifications even when old sub was "Services"
        if sub == "Services" and canon_ind == "Consumer Retail & Services":
            canon_ind, canon_sec = "Transportation & Logistics", "Industrials"

        if not sub:
            sub = canon_ind

        new_syms[sym] = {
            "sector": canon_sec,
            "industry": canon_ind,
            "sub_industry": sub,
        }
        if canon_ind != "Other":
            industries_parent[canon_ind] = canon_sec
        if sub != "Other":
            sub_industries_parent[sub] = canon_ind

    out = {
        "asof": sm.get("asof") or "2026-12-25",
        "count": len(new_syms),
        "nse_matched": len(nse_map),
        "nse_overlays_applied": overlay_hits,
        "curated_subsectors_applied": curated_hits,
        "industries": dict(sorted(industries_parent.items())),
        "sub_industries": dict(sorted(sub_industries_parent.items())),
        "symbols": new_syms,
    }
    sm_path.write_text(json.dumps(out, separators=(",", ":")), encoding="utf-8")
    return {
        "symbols": len(new_syms),
        "nse_matched": len(nse_map),
        "nse_overlays_applied": overlay_hits,
        "curated_subsectors_applied": curated_hits,
        "industries": len(industries_parent),
        "sub_industries": len(sub_industries_parent),
    }


def map_yf_profile(sym: str, yf_sector: str, yf_industry: str, long_name: str = "") -> Optional[Tuple[str, str, str]]:
    """Map a Yahoo Finance (sector, industry, longName) profile to our (industry, sector, sub_industry)."""
    yi = str(yf_industry or "").strip()
    ys = str(yf_sector or "").strip()
    if sym.upper() in CURATED_SUBSECTORS:
        return CURATED_SUBSECTORS[sym.upper()]
    if yi in CANONICAL_MAP:
        ind, sec = CANONICAL_MAP[yi]
        sub = SUB_NORMALIZE.get(yi, yi)
    elif ys in CANONICAL_MAP:
        ind, sec = CANONICAL_MAP[ys]
        sub = yi or ys
    elif yi:
        ind, sec, sub = yi, (ys or "Other"), yi
    else:
        return None
    ind, sec, sub = _refine_from_nse_name(sym.upper(), "", str(long_name or ""), ind, sec, sub)
    return ind, sec, sub


def auto_map_new_ipos(
    root: Path,
    cache_path: Optional[Path] = None,
    max_lookups: int = 60,
    fetcher=None,
) -> Dict[str, int]:
    """Automatically classify unmapped symbols in young_ipo_symbols.txt using cached yfinance lookups."""
    sm_path = root / "docs" / "data" / "sector" / "sector_map.json"
    ipo_path = root / "docs" / "data" / "lists" / "young_ipo_symbols.txt"
    if not sm_path.exists() or not ipo_path.exists():
        return {"checked": 0, "mapped": 0, "cached": 0}

    sm = json.loads(sm_path.read_text(encoding="utf-8"))
    syms = sm.setdefault("symbols", {})
    industries_parent = sm.setdefault("industries", {})
    sub_parent = sm.setdefault("sub_industries", {})

    ipo_syms = [
        ln.strip().upper()
        for ln in ipo_path.read_text(encoding="utf-8").splitlines()
        if ln.strip() and not ln.strip().startswith("#")
    ]
    missing = [s for s in dict.fromkeys(ipo_syms) if (syms.get(s) or {}).get("industry", "Other") == "Other"]
    if not missing:
        return {"checked": 0, "mapped": 0, "cached": 0}

    cpath = cache_path or (root / "cache" / "sector" / "ipo_sector_cache.json")
    cache: Dict[str, Dict[str, str]] = {}
    if cpath.exists():
        try:
            cache = json.loads(cpath.read_text(encoding="utf-8"))
        except Exception:
            cache = {}

    if fetcher is None:
        import yfinance as yf

        def fetcher(symbol: str) -> Dict[str, str]:
            info = yf.Ticker(f"{symbol}.NS").info or {}
            return {
                "sector": str(info.get("sector") or ""),
                "industry": str(info.get("industry") or ""),
                "longName": str(info.get("longName") or info.get("shortName") or ""),
            }

    checked = 0
    mapped = 0
    used_cache = 0
    dirty_cache = False
    dirty_sm = False

    for sym in missing:
        if sym in cache:
            prof = cache[sym]
            used_cache += 1
        elif checked < max_lookups:
            try:
                prof = fetcher(sym) or {}
            except Exception:
                prof = {}
            cache[sym] = {
                "sector": str(prof.get("sector") or ""),
                "industry": str(prof.get("industry") or ""),
                "longName": str(prof.get("longName") or ""),
            }
            dirty_cache = True
            checked += 1
        else:
            continue

        hit = map_yf_profile(sym, prof.get("sector", ""), prof.get("industry", ""), prof.get("longName", ""))
        if hit:
            ind, sec, sub = hit
            syms[sym] = {"sector": sec, "industry": ind, "sub_industry": sub}
            if ind != "Other":
                industries_parent[ind] = sec
            if sub != "Other":
                sub_parent[sub] = ind
            mapped += 1
            dirty_sm = True

    if dirty_cache:
        cpath.parent.mkdir(parents=True, exist_ok=True)
        cpath.write_text(json.dumps(cache, indent=2, sort_keys=True), encoding="utf-8")
    if dirty_sm:
        sm["count"] = len(syms)
        sm["industries"] = dict(sorted(industries_parent.items()))
        sm["sub_industries"] = dict(sorted(sub_parent.items()))
        tmp = sm_path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(sm, separators=(",", ":")), encoding="utf-8")
        tmp.replace(sm_path)

    return {"checked": checked, "mapped": mapped, "cached": used_cache}


if __name__ == "__main__":
    print(json.dumps(rebuild(Path(".")), indent=2))
