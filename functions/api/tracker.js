/**
 * Cloudflare Worker / Pages Function: GET & PUT /api/tracker
 *
 * Optional RM 0 cross-device sync for Saved / Applied / Notes & Preferences
 * using Cloudflare KV (binding name: TRACKER_KV).
 *
 * If TRACKER_KV is not bound yet, returns { available: false } cleanly so the
 * app continues working via browser localStorage without errors.
 */

function sanitizeSyncKey(raw) {
  const cleaned = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "");
  return cleaned.length >= 6 ? cleaned.slice(0, 48) : "";
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export async function handleTrackerRequest(request, env) {
  const kv = env?.TRACKER_KV;
  const reqUrl = new URL(request.url);
  const key = sanitizeSyncKey(reqUrl.searchParams.get("key"));

  if (!kv) {
    return jsonResponse({
      available: false,
      message: "Cloudflare KV (TRACKER_KV) is not bound yet. Using local browser storage.",
    });
  }

  if (reqUrl.searchParams.get("ping") === "1") {
    return jsonResponse({ available: true });
  }

  if (!key) {
    return jsonResponse(
      { available: true, error: "Sync code must be at least 6 letters/numbers." },
      400
    );
  }

  const kvKey = `sync:${key}`;

  if (request.method === "GET") {
    const raw = await kv.get(kvKey);
    if (!raw) {
      return jsonResponse({ available: true, found: false, tracker: {}, prefs: null });
    }
    try {
      const parsed = JSON.parse(raw);
      return jsonResponse({
        available: true,
        found: true,
        updatedAt: parsed.updatedAt || null,
        tracker: parsed.tracker || {},
        prefs: parsed.prefs || null,
      });
    } catch {
      return jsonResponse({ available: true, found: false, tracker: {}, prefs: null });
    }
  }

  if (request.method === "PUT" || request.method === "POST") {
    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ available: true, error: "Invalid JSON body." }, 400);
    }

    const payload = {
      updatedAt: new Date().toISOString(),
      tracker: body?.tracker && typeof body.tracker === "object" ? body.tracker : {},
      prefs: body?.prefs && typeof body.prefs === "object" ? body.prefs : null,
    };

    const serialized = JSON.stringify(payload);
    if (serialized.length > 512 * 1024) {
      return jsonResponse({ available: true, error: "Payload too large." }, 413);
    }

    await kv.put(kvKey, serialized);
    return jsonResponse({ available: true, saved: true, updatedAt: payload.updatedAt });
  }

  return jsonResponse({ error: "Method not allowed." }, 405);
}

export async function onRequest(context) {
  return handleTrackerRequest(context.request, context.env);
}
