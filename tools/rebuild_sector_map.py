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
    "Consumer Services": ("Consumer Retail & Services", "Consumer"),
    "Services": ("Consumer Retail & Services", "Consumer"),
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
    "Specialty Business Services": ("Diversified Industrials", "Industrials"),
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
    "Services": ("Consumer Retail & Services", "Consumer"),
}

SUB_NORMALIZE: Dict[str, str] = {
    "Specialty chemicals": "Specialty Chemicals",
    "Defence & aerospace": "Aerospace & Defense",
    "Industrial machinery": "Industrial Machinery",
    "–": "IT Services",
}


def fetch_nse_nifty_sectors() -> Dict[str, str]:
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        "Accept": "*/*",
    }
    sym_to_nse_ind: Dict[str, str] = {}
    for url in NIFTY_CSVS:
        try:
            r = requests.get(url, headers=headers, timeout=15)
            if not r.ok:
                continue
            for row in csv.DictReader(io.StringIO(r.text)):
                sym = str(row.get("Symbol") or "").strip().upper()
                ind = str(row.get("Industry") or "").strip()
                if sym and ind and sym not in sym_to_nse_ind:
                    sym_to_nse_ind[sym] = ind
        except Exception:
            continue
    return sym_to_nse_ind


def rebuild(root: Path) -> Dict[str, int]:
    sm_path = root / "docs" / "data" / "sector" / "sector_map.json"
    sm = json.loads(sm_path.read_text(encoding="utf-8"))
    old_syms = sm.get("symbols") or {}
    nse_map = fetch_nse_nifty_sectors()

    new_syms: Dict[str, Dict[str, str]] = {}
    industries_parent: Dict[str, str] = {}
    sub_industries_parent: Dict[str, str] = {}

    for sym, meta in sorted(old_syms.items()):
        raw_ind = str((meta or {}).get("industry") or "").strip()
        raw_sec = str((meta or {}).get("sector") or "").strip()
        sub = SUB_NORMALIZE.get(raw_ind, raw_ind)

        if raw_ind in CANONICAL_MAP:
            canon_ind, canon_sec = CANONICAL_MAP[raw_ind]
        elif sym in nse_map and nse_map[sym] in NSE_IND_FALLBACK:
            canon_ind, canon_sec = NSE_IND_FALLBACK[nse_map[sym]]
            if not sub or sub == "Other":
                sub = nse_map[sym]
        elif raw_ind and raw_ind != "Other":
            canon_ind = raw_ind
            canon_sec = raw_sec or "Other"
        else:
            canon_ind = "Other"
            canon_sec = "Other"
            sub = "Other"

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
        "asof": sm.get("asof") or "2026-12-15",
        "count": len(new_syms),
        "nse_matched": len(nse_map),
        "industries": dict(sorted(industries_parent.items())),
        "sub_industries": dict(sorted(sub_industries_parent.items())),
        "symbols": new_syms,
    }
    sm_path.write_text(json.dumps(out, separators=(",", ":")), encoding="utf-8")
    return {
        "symbols": len(new_syms),
        "nse_matched": len(nse_map),
        "industries": len(industries_parent),
        "sub_industries": len(sub_industries_parent),
    }


if __name__ == "__main__":
    print(json.dumps(rebuild(Path(".")), indent=2))
