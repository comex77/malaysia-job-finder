/**
 * Cloudflare Worker / Pages Function: POST /api/ats-fix
 *
 * Optional RM 0 AI ATS Resume Polish powered by Google AI Studio's free-tier Gemini Flash.
 * Requires GEMINI_API_KEY configured in Cloudflare Worker Settings -> Variables and Secrets.
 * Returns { available: false } cleanly when not configured so the built-in local ATS fixer works seamlessly.
 */

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export async function handleAtsFixRequest(request, env) {
  const apiKey = String(env?.GEMINI_API_KEY || "").trim();

  if (request.method === "GET") {
    return jsonResponse({ available: Boolean(apiKey) });
  }

  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed." }, 405);
  }

  if (!apiKey) {
    return jsonResponse({
      available: false,
      message:
        "Add a free Google AI Studio GEMINI_API_KEY in Cloudflare Worker Settings -> Variables and Secrets to enable AI Polish (the built-in Auto-Fix works offline without any key).",
    });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ available: true, error: "Invalid JSON body." }, 400);
  }

  const resumeText = String(body?.resumeText || "").trim();
  const targetJobTitle = String(body?.targetJobTitle || "").trim();
  const targetJobDescription = String(body?.targetJobDescription || "").trim();

  if (resumeText.length < 40) {
    return jsonResponse({ available: true, error: "Please provide more resume text first." }, 400);
  }

  const prompt = [
    "You are an expert Malaysian career coach and ATS resume specialist.",
    "Rewrite and format the candidate's resume into a spotless, single-column ATS-friendly plain-text resume.",
    "STRICT RULES:",
    "1. NEVER invent fake jobs, companies, degrees, dates, or fake numbers. Preserve factual accuracy.",
    "2. Use standard ATS uppercase headings: PROFESSIONAL SUMMARY, CORE SKILLS, WORK EXPERIENCE, EDUCATION, CERTIFICATIONS & LANGUAGES (only include sections relevant to the resume).",
    "3. Start experience bullets with '• ' and strong past-tense action verbs (replace passive 'Responsible for' / 'Helped with').",
    "4. Keep line 1 as the candidate's FULL NAME, line 2 as clean contact info separated by ' | '.",
    "5. Remove emojis, icons, tables, or decorative characters.",
    targetJobTitle
      ? `6. Naturally prioritize existing relevant skills and truthful phrasing aligned with this target role: ${targetJobTitle}.`
      : "",
    "",
    "Return ONLY valid JSON with keys:",
    '{"fixed_resume": "<full ATS-friendly plain text resume>", "improvements": ["<short bullet of what was improved>"]}',
    "",
    targetJobDescription
      ? `TARGET JOB DESCRIPTION (reference only, do not fabricate skills):\n${targetJobDescription.slice(0, 1800)}\n`
      : "",
    `CANDIDATE RESUME:\n${resumeText.slice(0, 7000)}`,
  ]
    .filter(Boolean)
    .join("\n");

  try {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`;
    const resp = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.25,
          responseMimeType: "application/json",
        },
      }),
    });
    if (!resp.ok) {
      throw new Error(`Gemini API HTTP ${resp.status}`);
    }

    const data = await resp.json();
    const rawOut = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
    const cleaned = rawOut.replace(/^```(?:json)?\s*|\s*```$/gs, "").trim();
    const parsed = JSON.parse(cleaned);

    return jsonResponse({
      available: true,
      fixed_resume: String(parsed.fixed_resume || "").trim(),
      improvements: Array.isArray(parsed.improvements) ? parsed.improvements.slice(0, 6) : [],
    });
  } catch (err) {
    return jsonResponse(
      { available: true, error: `AI Polish failed: ${err.message || "Unknown error"}` },
      502
    );
  }
}

export async function onRequest(context) {
  return handleAtsFixRequest(context.request, context.env);
}
