# serve.py
import os
os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "True")

from fastapi import FastAPI, UploadFile, File, HTTPException
import shutil
import time
import uuid
import random
import gc
import traceback
import warnings

import numpy as np
import pandas as pd
import scanpy as sc
import torch

warnings.filterwarnings("ignore")

from utils.Preprocessing import preprocess_ST, fill_genes
from Model.Train_and_Predict import protein_predict


#----------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------
# DGAT's protein_predict appends "{n_genes}_gene_{n_proteins}_protein" to this
# base directory. With 11,535 genes and 31 proteins it resolves to:
#   /app/models/11535_gene_31_protein
MODEL_DIR = os.getenv("DGAT_MODEL_DIR", "/app/models")
MODEL_SUBDIR = os.path.join(MODEL_DIR, "11535_gene_31_protein")
REQUIRED_MODEL_FILES = [
    "encoder_mRNA.pth",
    "encoder_protein.pth",
    "decoder_mRNA.pth",
    "decoder_protein.pth",
]

# Ephemeral cache for PyG graph data
PYG_DIR = os.getenv("DGAT_PYG_DIR", "/tmp/pyg_data")

# Reference lists matching the pretrained model dimensions
GENE_LIST_PATH = "/app/resources/common_gene_11535.txt"
PROTEIN_LIST_PATH = "/app/resources/common_protein_31.txt"

# Safety gate: do not fabricate coordinates unless explicitly enabled
ALLOW_DUMMY_SPATIAL = os.getenv("ALLOW_DUMMY_SPATIAL", "false").lower() == "true"

# Globals populated on startup
common_gene = []
common_protein = []

app = FastAPI(title="DGAT Inference API")

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
def find_missing_model_files():
    return [
        f for f in REQUIRED_MODEL_FILES
        if not os.path.exists(os.path.join(MODEL_SUBDIR, f))
    ]

def check_spatial_metadata(adata):
    """
    Returns a list of missing required spatial fields for DGAT graph building.
    Requires:
      - adata.obsm['spatial'] : (n_spots, >=2) numeric coordinates
      - adata.uns['spatial']
      - adata.uns['name']
    """
    missing = []

    has_obsm = False
    if "spatial" in adata.obsm:
        try:
            coords = np.asarray(adata.obsm["spatial"])
            if coords.ndim == 2 and coords.shape[0] > 0 and coords.shape[1] >= 2:
                has_obsm = True
        except Exception:
            has_obsm = False
    if not has_obsm:
        missing.append("adata.obsm['spatial']")

    if "spatial" not in adata.uns:
        missing.append("adata.uns['spatial']")

    if "name" not in adata.uns:
        missing.append("adata.uns['name']")

    return missing


def inject_dummy_spatial(adata, fallback_name):
    """Only used when ALLOW_DUMMY_SPATIAL=true for pipeline smoke tests."""
    n_spots = int(adata.n_obs)
    np.random.seed(2025)
    adata.obsm["spatial"] = np.random.rand(n_spots, 2).astype(np.float32) * 1000.0
    adata.uns["spatial"] = {"dummy_sample": {}}
    adata.uns["name"] = os.path.splitext(os.path.basename(fallback_name))[0] or "dummy_sample"
    print("⚠️ Injected dummy spatial coordinates (results are not biologically meaningful).")


def _matrix_to_dataframe(matrix, columns):
    if isinstance(matrix, pd.DataFrame):
        df = matrix.copy()
        if df.shape[1] == len(columns):
            df.columns = columns
        return df
    arr = np.asarray(matrix)
    if arr.ndim == 2 and arr.shape[1] == len(columns):
        return pd.DataFrame(arr, columns=columns)
    return None


def extract_protein_dataframe(pred_adata, proteins):
    """
    Try common locations where DGAT's protein_predict may store predictions.
    Returns (DataFrame | None, source_description | None).
    """
    obsm_candidates = [
        "protein",
        "proteins",
        "protein_predictions",
        "predicted_protein",
        "pred_protein",
        "protein_pred",
        "protein_expression",
    ]
    for key in obsm_candidates:
        if key in pred_adata.obsm:
            df = _matrix_to_dataframe(pred_adata.obsm[key], proteins)
            if df is not None:
                return df, f"obsm['{key}']"

    layer_candidates = ["protein", "proteins", "protein_predictions", "predicted_protein"]
    if hasattr(pred_adata, "layers"):
        for key in layer_candidates:
            if key in pred_adata.layers:
                df = _matrix_to_dataframe(pred_adata.layers[key], proteins)
                if df is not None:
                    return df, f"layers['{key}']"

    # Fallback: predicted AnnData may have proteins as variables
    if pred_adata.n_vars == len(proteins):
        df = _matrix_to_dataframe(pred_adata.X, proteins)
        if df is not None:
            return df, "X"

    return None, None


def _json_float(value):
    try:
        f = float(value)
        if np.isnan(f) or np.isinf(f):
            return None
        return round(f, 6)
    except Exception:
        return None


def build_protein_stats(df):
    """Per-protein summary statistics for the results page."""
    means = df.mean(numeric_only=True)
    medians = df.median(numeric_only=True)
    stds = df.std(numeric_only=True)
    mins = df.min(numeric_only=True)
    maxs = df.max(numeric_only=True)

    stats = []
    for name in df.columns:
        stats.append({
            "name": str(name),
            "mean": _json_float(means.get(name)),
            "median": _json_float(medians.get(name)),
            "std": _json_float(stds.get(name)),
            "min": _json_float(mins.get(name)),
            "max": _json_float(maxs.get(name)),
        })
    return stats

#---------------------------------------------------------------------
# Startup
#---------------------------------------------------------------------
@app.on_event("startup")
def startup_event():
    global common_gene, common_protein

    print("⏳ Initializing DGAT environment...")
    
    # SET SEEDS (From the notebook)
    seed = 2025
    torch.manual_seed(seed)
    np.random.seed(seed)
    random.seed(seed)

    os.makedirs(PYG_DIR, exist_ok=True)

    try: 
        # Load the required lists to ensure prediction input matches training data
        with open(GENE_LIST_PATH, "r") as f: 
            common_gene = [line.strip() for line in f if line.strip()]

        with open(PROTEIN_LIST_PATH, "r") as f: 
            common_protein = [line.strip() for line in f if line.strip()]
        
        print(f"✅ Loaded {len(common_gene)} genes and {len(common_protein)} proteins.")
        print(f"✅ Model directory set to: {MODEL_DIR}")

        missing = find_missing_model_files()
        if missing:
            print(f"❌ Missing model files in {MODEL_SUBDIR}: {missing}")
        else:
            print(f"✅ Pretrained weights present in {MODEL_SUBDIR}")

        print("✅ Server ready to accept inference requests.")  
        
    except Exception as e:
        print(f"❌ Failed to load resources: {traceback.format_exc()}")

# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------
@app.get("/")
def read_root():
    return {"status": "online", "service": "DGAT Inference API"}

@app.get("/health")
def health_check():
    missing = find_missing_model_files()
    return {
        "status": "ok",
        "modelsPresent": len(missing) == 0,
        "missingModelFiles": missing,
        "modelDir": MODEL_DIR,
        "modelSubdir": MODEL_SUBDIR,
        "genesLoaded": len(common_gene),
        "proteinsLoaded": len(common_protein),
    }

@app.post("/analyze")
async def analyze_document(file: UploadFile = File(...)):

    if not file.filename or not file.filename.lower().endswith(".h5ad"):
        raise HTTPException(
            status_code=400,
            detail="Only .h5ad spatial transcriptomics files are supported.",
        )

    # Save uploaded file temporarily
    temp_file_path = f"/tmp/{uuid.uuid4().hex}_{os.path.basename(file.filename)}"
    
    with open(temp_file_path, "wb") as buffer:
        shutil.copyfileobj(file.file, buffer)
        
    start_time = time.time()
    
    try:
        print(f"⬇️ Received file: {file.filename}")

        missing_models = find_missing_model_files()
        if missing_models:
            raise HTTPException(
                status_code=500,
                detail=f"Model weights missing in {MODEL_SUBDIR}: {missing_models}",
            )

        print(f"Running analysis on {file.filename}...")
        adata = sc.read_h5ad(temp_file_path)
        adata.var_names_make_unique()

        missing_spatial = check_spatial_metadata(adata)
        dummy_spatial = False
        if missing_spatial:
            if not ALLOW_DUMMY_SPATIAL:
                raise HTTPException(
                    status_code=400,
                    detail=(
                        "Input is missing required spatial metadata: "
                        + ", ".join(missing_spatial)
                        + ". Provide a Visium-style .h5ad with spatial coordinates, "
                          "or set ALLOW_DUMMY_SPATIAL=true for pipeline testing only."
                    ),
                )
            inject_dummy_spatial(adata, file.filename)
            dummy_spatial = True

        # Perform QC and normalization        
        preprocess_ST(adata)
        # Fill in missing genes with zeros to match the training set
        adata = fill_genes(adata, common_gene)
        
        # 4. Run the prediction
        print("🤖 Running DGAT prediction (this may take a few minutes)...")
        
        with torch.no_grad():
        # protein_predict loads the .pth files from model_save_dir internally
            pred_adata = protein_predict(
                adata, 
                common_gene, 
                common_protein, 
                MODEL_DIR,
                PYG_DIR,
            )

        processing_time = round(time.time() - start_time, 2)
        print(f"✅ Analysis complete in {processing_time} seconds.")

        protein_df, results_source = extract_protein_dataframe(pred_adata, common_protein)
        proteins_payload = build_protein_stats(protein_df) if protein_df is not None else []

        if protein_df is None:
            print(
                "⚠️ Could not locate protein prediction matrix in pred_adata. "
                f"obsm keys={list(pred_adata.obsm.keys()) if hasattr(pred_adata, 'obsm') else []}, "
                f"n_vars={pred_adata.n_vars}"
            )

        results_summary = {
            "spotsProcessed": int(pred_adata.n_obs),
            "genesMatched": len(common_gene),
            "proteinsPredicted": len(common_protein),
            "processingTimeSeconds": processing_time,
            "modelDir": MODEL_DIR,
            "resultsSource": results_source,
            "dummySpatial": dummy_spatial,
        }

        return {
            "status": "success",
            "message": f"Analysis complete for {file.filename}",
            "filename": file.filename,
            "processing_time_seconds": processing_time,
            "spots_processed": int(pred_adata.n_obs),
            "resultsSummary": results_summary,
            "proteins": proteins_payload,
        }
    except HTTPException:
        raise

    except Exception as e:
        print(f"❌ Error during analysis: {traceback.format_exc()}")
        raise HTTPException(status_code=500, detail=f"Analysis failed: {e}")
        
    finally:
        # Clean up the temp file
        if os.path.exists(temp_file_path):
            os.remove(temp_file_path)
        gc.collect()