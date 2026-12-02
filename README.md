# ext-tn-publicar-app

Lightweight Chrome extension (Manifest V3) that links Tienda Nube publishes into GBP.

It does **not** store credentials. It uses the ML-Publicar browser session, **claims a batch** of pending jobs (default **10**, max 20), fills the GBP form **one-by-one**, and reports success so Publicar marks each row as vinculado.

## Install (developer mode)

1. Download ZIP: https://github.com/GabeADemarco/ext-tn-publicar-app/archive/refs/heads/main.zip
2. Unzip somewhere stable
3. Chrome → `chrome://extensions` → **Developer mode**
4. **Load unpacked** → select the `extension/` folder
5. Stay logged into ML-Publicar in the same Chrome profile (`https://apps.gaussonline.com.ar/publicar`)
6. Open GBP vinculaciones (grid / alta popup) before claiming — any `gbpNN.globalbluepoint.com` host (e.g. **gbp101**, gbp83). After reload/update of the extension, **refresh** that GBP tab so the content script injects.

Options (extension details → Extension options): Publicar base URL + batch size.
**Default base URL = prod** (`https://apps.gaussonline.com.ar/publicar`). If it still says local (`127.0.0.1`), the side panel shows a warning — change Options (or clear the old stored URL after upgrading from ≤0.3.2).

If the popup shows `idle · cola 0` right after claim with an error about the GBP tab / content script: the claim worked but linking stopped — fix the open GBP URL/tab and claim again (or retry remaining local queue).

## Operator flow

1. Publicar → TiendaNube → **Vincular** (pending live rows)
2. Open GBP vinculaciones in this Chrome (Agregar Registro popup ready)
3. Keep GBP **grid** open: `…/pastoriza/wfmGeneric.aspx` (not only the EditNew popup).
4. Side panel must show `v0.3.6` and the Publicar base URL (prod by default). Hotkeys (change in `chrome://extensions/shortcuts`): **Ctrl+Shift+X** opens the panel, **Ctrl+Shift+Q** claims a batch, **Ctrl+Shift+S** starts/stops queue processing. The extension does **not** tick GBP «carga secuencial / no cerrar» (`chkSupport`). After verify, filters on the GBP grid are cleared again so the list is not left empty. While processing/confirming it heartbeats so **Liberar** in Publicar skips that job; the side panel also syncs the local queue against active claims.
5. **Claim lote** (`Ctrl+Shift+Q`) reserves jobs only.
6. **Procesar 1** (one job): clicks **Agregar Registro** on the grid → fills EditNew → `__doPostBack` → filters the grid by productId/variantId → if the row appears, marks Publicar vinculado automatically.
7. **Procesar cola en cadena** (`Ctrl+Shift+S`): runs the whole local queue one-by-one with a **10 s** pause after each finished job before the next. Press **S** again to stop. Stops (and plays a short Windows Background chime) when the queue is empty, on manual confirm, on error, or on cancel. Single «Procesar 1» still does not auto-chain.
8. If verification finds 0 rows, the panel asks for manual confirm/fail (chain stops + chime).
9. If you **Vaciar cola local** without skipping: **Liberar claims en Publicar** / Vincular UI.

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
