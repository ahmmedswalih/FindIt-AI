# FindIt AI

Campus lost-and-found application with React, Express, MySQL, FastAPI, CLIP, EasyOCR, and local Qdrant vector search.

## Development accounts
| Role | Email | Password |
|---|---|---|
| Student | `student@example.com` | `Campus123!` |
| Faculty | `faculty@example.com` | `Campus123!` |
| Admin | `admin@example.com` | `Campus123!` |

## Windows PowerShell setup

### 1. MySQL
Start your local MySQL service, then in the project root:`
```powershell
mysql -u root -p < database/schema.sql
mysql -u root -p findit_ai < database/seed.sql
# Existing database only:
mysql -u root -p findit_ai < database/migrate_ai.sql
mysql -u root -p findit_ai < database/migrate_roles.sql
mysql -u root -p findit_ai < database/migrate_matching_jobs.sql
mysql -u root -p findit_ai < database/migrate_ocr_matching_review.sql
mysql -u root -p findit_ai < database/migrate_admin_invitations.sql
```

### 
Official Qdrant release `v1.20.0` includes `qdrant-x86_64-pc-windows-msvc.zip`.
```powershell
Invoke-WebRequest https://github.com/qdrant/qdrant/releases/download/v1.20.0/qdrant-x86_64-pc-windows-msvc.zip -OutFile qdrant.zip
Expand-Archive .\qdrant.zip -DestinationPath .\qdrant
Set-Location .\qdrant
.\qdrant.exe
```
Keep this PowerShell window open. Check health in another window:
```powershell
Invoke-RestMethod http://127.0.0.1:6333/healthz
```
Stop with `Ctrl+C`. Qdrant stores local data beneath its executable working directory. If port 6333 is busy, stop the conflicting process with `Get-NetTCPConnection -LocalPort 6333` and `Stop-Process -Id <PID>`.

### 3. AI service
CLIP model files download once on first start into `ai-service/.model-cache`; expect roughly 600 MB of downloads/storage and several GB of RAM. CPU works but first inference can take seconds; CUDA is used automatically only when PyTorch detects it.
```powershell
Set-Location ai-service
py -m venv .venv
.\.venv\Scripts\Activate.ps1
Copy-Item .env.example .env
pip install -r requirements.txt
uvicorn main:app --host 127.0.0.1 --port 8000
```
If script execution is restricted for the current PowerShell process: `Set-ExecutionPolicy -Scope Process Bypass`.
Health check: `Invoke-RestMethod http://127.0.0.1:8000/health`.

### 4. Express API
```powershell
Set-Location backend
Copy-Item .env.example .env
# Edit .env: set DB_PASSWORD and a long random JWT_SECRET
npm install
npm run dev
```

### 5. Frontend
```powershell
Set-Location ..
npm install
npm run dev
```

## Configuration
Backend `.env`: `PORT`, `CLIENT_URL`, `JWT_SECRET`, `JWT_EXPIRES_IN`, `AI_SERVICE_URL`, `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`.

AI `.env`: `QDRANT_URL`, `QDRANT_COLLECTION`, `CLIP_MODEL`, `MODEL_CACHE_DIR`, `OCR_ENABLED`, and five signal weights.

## AI pipeline
`openai/clip-vit-base-patch32` creates normalized 512-dimensional image and text vectors in one shared embedding space. Qdrant holds named `text` and `image` vectors with report metadata; MySQL remains authoritative. New or updated reports are indexed asynchronously, Qdrant retrieves opposite-type candidates, and the service ranks up to five candidates.

Scores combine normalized available signals: image 25%, text 25%, reliable OCR 25%, location token overlap 15%, date proximity within 14 days 5%, and exact category 5%. Missing signals are removed and remaining weights are renormalized. OCR uses cached uploaded-image results only; low-confidence isolated characters and configured generic terms are excluded, while exact alphanumeric or long numeric identifiers are stronger evidence. A score is a ranking signal, never ownership proof.

EasyOCR is loaded once with the AI service and is available at its internal `/ai/ocr` endpoint. It returns recognized label/serial text and confidence. The frontend does not call internal AI routes directly, and OCR evidence must not automatically approve a claim.

## Administrator invitations
Existing Admins can create a one-time invitation from **Admin → Users**. The raw invitation token is shown once and stored only as a SHA-256 hash; redemption is transactional, email-bound when supplied, and expires by default after 60 minutes.

For a first local administrator only, set temporary PowerShell session variables and run the deployer-only CLI. It refuses to run if any Admin already exists:
```powershell
Set-Location backend
$env:BOOTSTRAP_ADMIN_EMAIL='authorized.admin@campus.edu'
$env:BOOTSTRAP_ADMIN_PASSWORD='use-a-strong-password'
$env:BOOTSTRAP_ADMIN_NAME='Authorized Administrator'
npm run bootstrap-admin
Remove-Item Env:BOOTSTRAP_ADMIN_EMAIL,Env:BOOTSTRAP_ADMIN_PASSWORD,Env:BOOTSTRAP_ADMIN_NAME
```

## Roles and access
- Public registration accepts only `Student` and `Faculty`; both can create lost and found reports, upload images, manage only their own reports, see their own matches, claims, and notifications.
- `Admin` is never accepted by public registration. Provision the initial administrator through the local seed or directly in MySQL with a bcrypt password hash; subsequent account-status changes require an authenticated Admin.
- JWTs contain only an account ID. On every protected request, Express reloads the account from MySQL and enforces its current role and active status. The API—not hidden buttons—enforces report ownership and Admin-only routes.

## Reindex existing reports
After starting Qdrant and the AI service, run this safe, repeatable backfill from `backend`. It upserts vectors and suggestions; it does not delete reports, users, claims, or existing match decisions.
```powershell
Set-Location backend
npm run reindex-reports
```
The command prints processed reports, refreshed suggestion counts, and failures. The matching-job table added by `database/migrate_matching_jobs.sql` records retryable failures. Express now starts an in-process matching worker: every new/updated report is queued automatically, and queued, failed, or interrupted jobs are recovered on startup and retried on the configured interval. Local CPU inference may take longer than the previous 12-second limit; set `AI_REQUEST_TIMEOUT_MS` in `backend/.env` if a slower machine needs more than the default 60 seconds.

## API additions
- `GET /api/dashboard/me` returns live Student/Faculty report, claim, and notification totals.
- `GET /api/items/matches` returns stored potential matches available to the requester.
- `GET /api/admin/matches`, `GET /api/admin/matching-jobs`, `POST /api/admin/matching/:type/:id/retry`, `PATCH /api/admin/matches/:id/review`, `GET /api/admin/claims/:id/evidence`, `GET /api/admin/ocr-results`, and the existing `/api/admin/*` routes are Admin-only. OCR runs only against locally stored uploads, is cached per image fingerprint, and is never exposed as a public image-URL endpoint. Claim proof images are served through the Admin-authorized evidence endpoint rather than the public report-image path.
- Internal AI routes: `POST /ai/embed-text`, `POST /ai/embed-image`, `POST /ai/index`, `POST /ai/candidates`, `POST /ai/match`, `POST /ai/ocr`, `DELETE /ai/index/{type}/{id}`, `GET /health`.

## Test procedure
1. Start all four services in the order above.
2. Log in as `student@example.com` and submit a lost black backpack report with a photo.
3. Submit a found black backpack from a different account.
4. Open Potential Matches after indexing completes; review reasons and score.
5. Submit a claim, log in as admin, and approve or reject it.

## Automated integration checks
After starting Qdrant and FastAPI, run:
```powershell
Set-Location ai-service
$env:RUN_AI_INTEGRATION='1'
py -m unittest tests.test_api
```
These checks cover real CLIP text-vector dimension, safe missing-image scoring, index insertion, and opposite-report retrieval. Exercise OCR with a readable label photo through `POST /ai/ocr`; verify MySQL match persistence with `SELECT * FROM matches ORDER BY created_at DESC;`. Stop the AI process with `Ctrl+C`.

## Troubleshooting and limitations
- A `503` from FastAPI usually means Qdrant is not running, CLIP download failed, or the model is still initializing.
- Reports still save when the AI service is unavailable; Express logs the skipped matching job.
- Qdrant is a retrieval index, not the source of record.
- The first EasyOCR start may download language assets. OCR may return no text for blurry or non-text photographs.
- Automated runtime tests requiring model downloads, Qdrant, and MySQL have not been run in this workspace. Static Python compilation and frontend production build are validated separately.
