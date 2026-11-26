# ext-tn-publicar-app

Lightweight Chrome extension (Manifest V3) that links Tienda Nube publishes into GBP.

It does **not** store credentials. It uses the ML-Publicar browser session, **claims a batch** of pending jobs (default **10**, max 20), fills the GBP form **one-by-one**, and reports success so Publicar marks each row as vinculado.

## Install (developer mode)

1. Download ZIP: https://github.com/GabeADemarco/ext-tn-publicar-app/archive/refs/heads/main.zip
2. Unzip somewhere stable
3. Chrome → `chrome://extensions` → **Developer mode**
4. **Load unpacked** → select the `extension/` folder
5. Stay logged into ML-Publicar in the same Chrome profile
6. Open GBP vinculaciones (grid / alta popup) before claiming — any `gbpNN.globalbluepoint.com` host (e.g. **gbp101**, gbp83). After reload/update of the extension, **refresh** that GBP tab so the content script injects.

Options (extension details → Extension options): Publicar base URL + batch size.

If the popup shows `idle · cola 0` right after claim with an error about the GBP tab / content script: the claim worked but linking stopped — fix the open GBP URL/tab and claim again (or retry remaining local queue).

## Operator flow

1. Publicar → TiendaNube → **Vincular** (pending live rows)
2. Open GBP vinculaciones in this Chrome (Agregar Registro popup ready)
3. Click the extension icon → **side panel** opens (shows `v0.1.x`). **Claim lote** reserves jobs only — does **not** type yet.
4. When ready → **Procesar 1** (exactly one job: type `**`+code, submit, wait for GBP refresh, then **stop**). Click again for the next.
5. On error the queue **pauses** (job kept); fix UI and Procesar 1 again, or **Saltar** to release that claim
6. If you **Vaciar cola local** without skipping: use **Liberar claims en Publicar** in the panel, or **Liberar mis claims** on `/tiendanube/vincular`
7. Each success → Publicar marks vinculado

## Publicar API

| Method | Path | Purpose |
|--------|------|---------|
| `POST` | `/tiendanube/vincular/extension/claim` | Body `{ "limit": 10 }` → `{ "jobs": [ ... ] }` |
| `POST` | `/tiendanube/vincular/extension/{id}/success` | Mark vinculado |
| `POST` | `/tiendanube/vincular/extension/{id}/fail` | Body `{ "error": "..." }` release claim |

`credentials: include` (session cookie). No API keys in the extension.

Job fields: `id`, `ean`, `gbp_code`, `gbp_description`, `tn_product_id`, `tn_variant_id`, `lease_until`.

## Repo

https://github.com/GabeADemarco/ext-tn-publicar-app
