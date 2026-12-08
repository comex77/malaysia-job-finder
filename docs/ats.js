/**
 * Elvi Job Finder — Client-Side ATS Resume Parser, Auditor, Auto-Fixer & DOCX/PDF Exporter
 * 100% browser-side, zero-cost, zero external uploads unless user clicks optional AI Polish.
 */

(function (globalScope) {
  const WEAK_OPENERS = [
    [/^\s*(?:was\s+)?responsible\s+for\s+([a-z]+ing)\b/i, (_, gerund) => toPastTense(gerund)],
    [/^\s*(?:was\s+)?responsible\s+for\s+/i, "Managed "],
    [/^\s*duties\s+includ(?:ed|ing)\s+([a-z]+ing)\b/i, (_, gerund) => toPastTense(gerund)],
    [/^\s*duties\s+includ(?:ed|ing)\s+/i, "Executed "],
    [/^\s*tasked\s+with\s+/i, "Delivered "],
    [/^\s*helped\s+(?:with|to)\s+/i, "Supported "],
    [/^\s*assisted\s+in\s+([a-z]+ing)\b/i, (_, gerund) => `Supported ${gerund.toLowerCase()}`],
    [/^\s*worked\s+on\s+/i, "Delivered "],
    [/^\s*handled\s+/i, "Managed "],
    [/^\s*dealt\s+with\s+/i, "Coordinated "],
    [/^\s*in\s+charge\s+of\s+/i, "Led "],
  ];

  const GERUND_MAP = {
    managing: "Managed",
    coordinating: "Coordinated",
    leading: "Led",
    developing: "Developed",
    creating: "Created",
    preparing: "Prepared",
    handling: "Managed",
    monitoring: "Monitored",
    organizing: "Organized",
    organising: "Organized",
    planning: "Planned",
    executing: "Executed",
    supporting: "Supported",
    maintaining: "Maintained",
    analyzing: "Analyzed",
    analysing: "Analyzed",
    reporting: "Reported",
    processing: "Processed",
    implementing: "Implemented",
    overseeing: "Oversaw",
    running: "Operated",
    building: "Built",
    improving: "Improved",
    tracking: "Tracked",
    liaising: "Liaised",
    ensuring: "Ensured",
    reviewing: "Reviewed",
    updating: "Updated",
    designing: "Designed",
    scheduling: "Scheduled",
    recruiting: "Recruited",
    training: "Trained",
  };

  const STRONG_VERBS_RE =
    /\b(achieved|administered|analyzed|built|collaborated|coordinated|created|delivered|designed|developed|directed|drove|established|executed|facilitated|generated|implemented|improved|increased|launched|led|managed|negotiated|optimized|organized|oversaw|planned|prepared|processed|reduced|resolved|spearheaded|streamlined|supervised|supported|trained)\b/i;

  const SECTION_PATTERNS = [
    { key: "summary", label: "PROFESSIONAL SUMMARY", re: /^(professional\s+summary|summary|profile|career\s+objective|objective|about\s+me)$/i },
    { key: "skills", label: "CORE SKILLS", re: /^(core\s+skills|skills|key\s+skills|technical\s+skills|competencies|skills\s*&\s*tools|expertise)$/i },
    { key: "experience", label: "WORK EXPERIENCE", re: /^(work\s+experience|professional\s+experience|experience|employment\s+history|career\s+history)$/i },
    { key: "education", label: "EDUCATION", re: /^(education|academic\s+background|qualifications|academic\s+qualifications)$/i },
    { key: "certifications", label: "CERTIFICATIONS & LANGUAGES", re: /^(certifications?|licenses?|awards?|languages?|certifications?\s*&\s*languages?|additional\s+information|achievements?)$/i },
  ];

  function toPastTense(word) {
    const low = String(word || "").toLowerCase();
    if (GERUND_MAP[low]) return GERUND_MAP[low];
    if (low.endsWith("ing") && low.length > 5) {
      const stem = low.slice(0, -3);
      return stem.charAt(0).toUpperCase() + stem.slice(1) + "ed";
    }
    return "Managed";
  }

  function decodeXmlEntities(str) {
    return String(str || "")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'");
  }

  function escapeXml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;");
  }

  /* ---------- Pure-JS DOCX Reader (uses native DecompressionStream) ---------- */

  async function inflateRawBytes(compressedBytes) {
    if (typeof DecompressionStream === "undefined") {
      throw new Error("Your browser does not support built-in DOCX decompression. Please upload PDF or TXT.");
    }
    const ds = new DecompressionStream("deflate-raw");
    const writer = ds.writable.getWriter();
    writer.write(compressedBytes);
    writer.close();
    const out = await new Response(ds.readable).arrayBuffer();
    return new Uint8Array(out);
  }

  async function extractDocxText(arrayBuffer) {
    const bytes = new Uint8Array(arrayBuffer);
    const view = new DataView(arrayBuffer);

    // Locate End of Central Directory (EOCD) signature 0x06054b50
    let eocdOffset = -1;
    const minOffset = Math.max(0, bytes.length - 65557);
    for (let i = bytes.length - 22; i >= minOffset; i--) {
      if (view.getUint32(i, true) === 0x06054b50) {
        eocdOffset = i;
        break;
      }
    }
    if (eocdOffset < 0) {
      throw new Error("Invalid DOCX file (ZIP directory not found).");
    }

    const totalEntries = view.getUint16(eocdOffset + 10, true);
    let cdOffset = view.getUint32(eocdOffset + 16, true);
    const decoder = new TextDecoder("utf-8");

    let docXmlBytes = null;
    for (let i = 0; i < totalEntries; i++) {
      if (view.getUint32(cdOffset, true) !== 0x02014b50) break;
      const compressionMethod = view.getUint16(cdOffset + 10, true);
      const compSize = view.getUint32(cdOffset + 20, true);
      const nameLen = view.getUint16(cdOffset + 28, true);
      const extraLen = view.getUint16(cdOffset + 30, true);
      const commentLen = view.getUint16(cdOffset + 32, true);
      const localHeaderOffset = view.getUint32(cdOffset + 42, true);

      const fileName = decoder.decode(bytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen));
      cdOffset += 46 + nameLen + extraLen + commentLen;

      if (fileName === "word/document.xml") {
        const lhNameLen = view.getUint16(localHeaderOffset + 26, true);
        const lhExtraLen = view.getUint16(localHeaderOffset + 28, true);
        const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
        const slice = bytes.subarray(dataStart, dataStart + compSize);
        if (compressionMethod === 0) {
          docXmlBytes = slice;
        } else if (compressionMethod === 8) {
          docXmlBytes = await inflateRawBytes(slice);
        } else {
          throw new Error(`Unsupported DOCX compression method (${compressionMethod}).`);
        }
        break;
      }
    }

    if (!docXmlBytes) {
      throw new Error("Could not find word/document.xml inside DOCX.");
    }

    const xml = decoder.decode(docXmlBytes);
    const paragraphs = xml.split(/<\/w:p>/i);
    const lines = [];
    for (const para of paragraphs) {
      const runs = [];
      const re = /<w:t[^>]*>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:br\/>/gi;
      let m;
      while ((m = re.exec(para)) !== null) {
        if (m[1] !== undefined) {
          runs.push(decodeXmlEntities(m[1]));
        } else if (/w:tab/i.test(m[0])) {
          runs.push(" ");
        } else {
          runs.push("\n");
        }
      }
      const line = runs.join("").replace(/[ \t]+/g, " ").trim();
      if (line) lines.push(line);
    }

    return lines.join("\n");
  }

  /* ---------- Client-Side PDF Text Extractor (on-demand PDF.js) ---------- */

  let pdfjsLibPromise = null;
  async function loadPdfJs() {
    if (!pdfjsLibPromise) {
      pdfjsLibPromise = import("https://cdn.jsdelivr.net/npm/pdfjs-dist@4.8.69/build/pdf.min.mjs").then(
        (mod) => {
          mod.GlobalWorkerOptions.workerSrc =
            "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.8.69/build/pdf.worker.min.mjs";
          return mod;
        }
      );
    }
    return pdfjsLibPromise;
  }

  async function extractPdfText(arrayBuffer) {
    const pdfjsLib = await loadPdfJs();
    const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(arrayBuffer) }).promise;
    const pages = [];

    for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
      const page = await pdf.getPage(pageNum);
      const content = await page.getTextContent();
      // Group text items into visual lines by Y coordinate (top to bottom), then X (left to right)
      const rows = [];
      for (const item of content.items) {
        const text = String(item.str || "").trim();
        if (!text) continue;
        const y = Math.round(item.transform[5] / 4) * 4;
        const x = item.transform[4];
        let row = rows.find((r) => Math.abs(r.y - y) <= 4);
        if (!row) {
          row = { y, items: [] };
          rows.push(row);
        }
        row.items.push({ x, text });
      }
      rows.sort((a, b) => b.y - a.y);
      const pageLines = rows.map((r) =>
        r.items
          .sort((a, b) => a.x - b.x)
          .map((i) => i.text)
          .join(" ")
          .replace(/\s+/g, " ")
          .trim()
      );
      pages.push(pageLines.join("\n"));
    }

    const full = pages.join("\n\n").trim();
    if (full.length < 30) {
      throw new Error(
        "This PDF appears to be a scanned image (no selectable text). Please upload a Word (.docx) or text-based PDF, or paste your CV text."
      );
    }
    return full;
  }

  async function extractResumeFromFile(file) {
    const name = String(file?.name || "").toLowerCase();
    if (name.endsWith(".txt") || file.type === "text/plain") {
      return (await file.text()).trim();
    }
    const buf = await file.arrayBuffer();
    if (name.endsWith(".docx") || file.type.includes("wordprocessingml")) {
      return extractDocxText(buf);
    }
    if (name.endsWith(".pdf") || file.type === "application/pdf") {
      return extractPdfText(buf);
    }
    throw new Error("Unsupported file type. Please upload a .pdf, .docx, or .txt resume.");
  }

  /* ---------- ATS Auditor ---------- */

  function sanitizeRawResume(rawText) {
    return String(rawText || "")
      .replace(/\r\n/g, "\n")
      .replace(/\r/g, "\n")
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/[\u201C\u201D]/g, '"')
      .replace(/[\u2013\u2014]/g, "-")
      .replace(/[\u2022\u25CF\u25AA\u25E6\u2023\u2043\u2219\u25A0\u2713\u2714\u2605\u2B50]/g, "•")
      // Strip emojis and private-use icon glyphs that break ATS parsers
      .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\uE000-\uF8FF]/gu, "")
      .replace(/[ \t]+/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function detectSectionHeading(line) {
    const cleaned = String(line || "")
      .replace(/^[\s•\-–—:|]+|[\s:|\-–—]+$/g, "")
      .trim();
    for (const sec of SECTION_PATTERNS) {
      if (sec.re.test(cleaned)) return sec;
    }
    return null;
  }

  function auditResumeAts(rawText, missingJobKeywords = []) {
    const text = String(rawText || "").trim();
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const words = text.split(/\s+/).filter(Boolean);
    const wordCount = words.length;

    const checks = [];
    let score = 0;

    // 1. Contact info
    const hasEmail = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(text);
    const hasPhone = /(\+?60|01\d|0\d)[\s-]?\d{3,4}[\s-]?\d{3,5}|\+?\d[\d\s-]{8,14}/.test(text);
    const hasLocation = /\b(kuala lumpur|selangor|petaling jaya|subang|shah alam|puchong|cyberjaya|malaysia|klang|damansara|ampang|kajang|bangi|cheras)\b/i.test(text);

    if (hasEmail && hasPhone) {
      score += 18;
      checks.push({
        status: "pass",
        title: "Contact details present",
        detail: hasLocation
          ? "Email, phone number, and KL/Selangor location detected."
          : "Email and phone detected. Consider adding 'Kuala Lumpur / Selangor, Malaysia' at the top.",
      });
    } else {
      score += hasEmail || hasPhone ? 8 : 0;
      checks.push({
        status: "fail",
        title: "Missing contact info",
        detail: `Add ${[!hasEmail && "email address", !hasPhone && "phone number"].filter(Boolean).join(" and ")} in plain text at the top (never inside a header/footer box).`,
      });
    }

    // 2. Standard ATS section headings
    const foundSections = new Set();
    for (const ln of lines) {
      const hit = detectSectionHeading(ln);
      if (hit) foundSections.add(hit.key);
    }
    const coreSections = ["experience", "education", "skills"];
    const missingCore = coreSections.filter((s) => !foundSections.has(s));
    if (missingCore.length === 0) {
      score += 20;
      checks.push({
        status: "pass",
        title: "Standard ATS section headings",
        detail: "Found Experience, Skills, and Education sections that ATS parsers recognize cleanly.",
      });
    } else {
      score += (3 - missingCore.length) * 6;
      checks.push({
        status: "warn",
        title: `Missing standard section heading(s): ${missingCore.join(", ")}`,
        detail: "Auto-Fix will standardize headings to PROFESSIONAL SUMMARY, CORE SKILLS, WORK EXPERIENCE, and EDUCATION.",
      });
    }

    // 3. Action verbs vs passive phrases
    const weakCount = lines.filter((ln) => WEAK_OPENERS.some(([re]) => re.test(ln.replace(/^[•\-*]\s*/, "")))).length;
    const strongCount = lines.filter((ln) => STRONG_VERBS_RE.test(ln)).length;
    if (weakCount === 0 && strongCount >= 3) {
      score += 18;
      checks.push({
        status: "pass",
        title: "Strong action verbs",
        detail: "Bullets use crisp action verbs without passive 'Responsible for' phrasing.",
      });
    } else {
      score += strongCount >= 2 ? 10 : 4;
      checks.push({
        status: "warn",
        title: weakCount > 0 ? `Found ${weakCount} passive bullet opener(s)` : "Add stronger action verbs",
        detail: "Auto-Fix replaces phrases like 'Responsible for' and 'Helped with' with direct action verbs.",
      });
    }

    // 4. Quantified results / numbers
    const metricsMatches = text.match(/\b(\d+%|\d+\+|RM\s?\d[\d,]*|\$\d[\d,]*|\d+\s*(?:clients?|projects?|team|members?|staff|campaigns?|outlets?|stores?|accounts?|months?|years?))\b/gi) || [];
    if (metricsMatches.length >= 3) {
      score += 16;
      checks.push({
        status: "pass",
        title: "Quantified achievements detected",
        detail: `Found ${metricsMatches.length} measurable figures/metrics — great for recruiters and ATS ranking.`,
      });
    } else {
      score += metricsMatches.length * 4;
      checks.push({
        status: "warn",
        title: "Low measurable impact numbers",
        detail: "Try adding concrete numbers (e.g. 'Managed 12 accounts', 'Cut turnaround time by 20%', 'Handled RM 500k budget').",
      });
    }

    // 5. Formatting cleanliness (icons, emojis, fancy symbols, length)
    const hasWeirdGlyphs = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\uE000-\uF8FF|]{2,}/u.test(text);
    const goodLength = wordCount >= 220 && wordCount <= 1100;
    if (!hasWeirdGlyphs && goodLength) {
      score += 16;
      checks.push({
        status: "pass",
        title: `Clean ATS formatting (${wordCount} words)`,
        detail: "Single-column friendly length and free of icon fonts/emojis that scramble ATS parsers.",
      });
    } else {
      score += !hasWeirdGlyphs ? 8 : 4;
      checks.push({
        status: "warn",
        title: hasWeirdGlyphs
          ? "ATS-unfriendly icons/symbols found"
          : wordCount < 220
          ? `Resume looks short (${wordCount} words)`
          : `Resume is long (${wordCount} words)`,
        detail: hasWeirdGlyphs
          ? "Auto-Fix strips decorative icons and emojis into clean plain bullets."
          : "Ideal ATS length is 350–850 words (1–2 clean pages).",
      });
    }

    // 6. Bullet structure
    const bulletLines = lines.filter((l) => /^[•\-*]/.test(l)).length;
    if (bulletLines >= 4) {
      score += 12;
      checks.push({
        status: "pass",
        title: "Scannable bullet points",
        detail: `${bulletLines} bullet points detected for quick recruiter scanning.`,
      });
    } else {
      score += 4;
      checks.push({
        status: "warn",
        title: "Few bullet points detected",
        detail: "Auto-Fix converts dense experience sentences into crisp ATS bullet points.",
      });
    }

    // Optional target-job keyword note
    if (missingJobKeywords.length) {
      checks.push({
        status: "warn",
        title: `${missingJobKeywords.length} target-job keyword(s) missing`,
        detail: `Consider adding relevant ones you actually have experience with: ${missingJobKeywords.slice(0, 6).join(", ")}.`,
      });
    }

    return {
      score: Math.max(0, Math.min(100, score)),
      wordCount,
      checks,
    };
  }

  /* ---------- Built-In Deterministic ATS Auto-Fixer ---------- */

  function upgradeBulletLine(line) {
    let text = String(line || "").replace(/^[•\-*>]+\s*/, "").trim();
    if (!text) return "";
    for (const [re, replacement] of WEAK_OPENERS) {
      if (re.test(text)) {
        text = text.replace(re, replacement);
        break;
      }
    }
    text = text.charAt(0).toUpperCase() + text.slice(1);
    return `• ${text}`;
  }

  function autoFixResumeAts(rawText, options = {}) {
    const cleaned = sanitizeRawResume(rawText);
    const rawLines = cleaned.split("\n").map((l) => l.trim()).filter(Boolean);
    if (!rawLines.length) {
      return {
        name: "YOUR NAME",
        contact: "",
        sections: [],
        plainText: "",
      };
    }

    // Extract header block (lines before the first recognized section heading, max 5 lines)
    let firstSectionIdx = rawLines.findIndex((ln) => Boolean(detectSectionHeading(ln)));
    if (firstSectionIdx < 0) firstSectionIdx = Math.min(3, rawLines.length);

    const headerLines = rawLines.slice(0, Math.min(firstSectionIdx, 5));
    const nameLine = (headerLines[0] || "YOUR NAME").replace(/^[•\-*\s]+/, "").trim();
    const contactParts = [];
    const emailMatch = cleaned.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i);
    const phoneMatch = cleaned.match(/(\+?60|01\d)[\s-]?\d{3,4}[\s-]?\d{3,5}|\+?\d[\d\s-]{8,14}/);
    const linkedinMatch = cleaned.match(/(?:https?:\/\/)?(?:www\.)?linkedin\.com\/in\/[a-z0-9_-]+/i);
    const locMatch = headerLines
      .slice(1)
      .join(" ")
      .match(/\b(Kuala Lumpur|Selangor|Petaling Jaya|Subang Jaya|Shah Alam|Puchong|Cyberjaya|Damansara|Klang|Ampang|Kajang|Bangi|Cheras)(?:,\s*Malaysia)?\b/i);

    if (locMatch) contactParts.push(locMatch[0].includes("Malaysia") ? locMatch[0] : `${locMatch[0]}, Malaysia`);
    else contactParts.push("Kuala Lumpur / Selangor, Malaysia");
    if (phoneMatch) contactParts.push(phoneMatch[0].trim());
    if (emailMatch) contactParts.push(emailMatch[0].trim());
    if (linkedinMatch) contactParts.push(linkedinMatch[0].trim());

    const contactLine = contactParts.join(" | ");

    // Bucket remaining lines into standardized ATS sections
    const buckets = {
      summary: [],
      skills: [],
      experience: [],
      education: [],
      certifications: [],
    };

    let currentKey = firstSectionIdx > 0 && headerLines.length < firstSectionIdx ? "summary" : "experience";
    const startIdx = Math.min(firstSectionIdx, headerLines.length);

    for (let i = startIdx; i < rawLines.length; i++) {
      const ln = rawLines[i];
      const sec = detectSectionHeading(ln);
      if (sec) {
        currentKey = sec.key;
        continue;
      }

      if (currentKey === "experience") {
        // Keep job-title/company/date lines unbulleted; upgrade descriptive lines to crisp bullets
        const looksLikeRoleHeader =
          /\b(20\d{2}|19\d{2}|present|current)\b/i.test(ln) ||
          (ln.length < 75 && /\b(sdn|bhd|berhad|manager|executive|specialist|coordinator|officer|analyst|engineer|lead|assistant|director|consultant)\b/i.test(ln) && !/^[•\-*]/.test(ln));

        if (looksLikeRoleHeader) {
          buckets.experience.push(ln.replace(/^[•\-*]+\s*/, ""));
        } else {
          buckets.experience.push(upgradeBulletLine(ln));
        }
      } else if (currentKey === "skills") {
        const items = ln
          .replace(/^[•\-*]+\s*/, "")
          .split(/[,|/;]+/)
          .map((s) => s.trim())
          .filter((s) => s.length >= 2 && s.length <= 45);
        buckets.skills.push(...items);
      } else {
        buckets[currentKey].push(ln);
      }
    }

    // Merge optional extra target-job skills selected by user
    const extraSkills = Array.isArray(options.addSkills) ? options.addSkills : [];
    const skillSet = new Map();
    for (const sk of [...buckets.skills, ...extraSkills]) {
      const clean = String(sk || "").trim();
      if (clean && !skillSet.has(clean.toLowerCase())) {
        skillSet.set(clean.toLowerCase(), clean);
      }
    }
    const finalSkills = Array.from(skillSet.values());

    const orderedSections = [];
    if (buckets.summary.length) {
      orderedSections.push({
        heading: "PROFESSIONAL SUMMARY",
        lines: [buckets.summary.join(" ").replace(/\s+/g, " ").trim()],
      });
    } else if (options.targetJobTitle) {
      orderedSections.push({
        heading: "PROFESSIONAL SUMMARY",
        lines: [
          `Results-driven professional targeting ${options.targetJobTitle} roles in Kuala Lumpur & Selangor, bringing structured execution, stakeholder collaboration, and measurable delivery.`,
        ],
      });
    }

    if (finalSkills.length) {
      orderedSections.push({
        heading: "CORE SKILLS",
        lines: [finalSkills.join(" • ")],
      });
    }

    if (buckets.experience.length) {
      orderedSections.push({
        heading: "WORK EXPERIENCE",
        lines: buckets.experience,
      });
    }

    if (buckets.education.length) {
      orderedSections.push({
        heading: "EDUCATION",
        lines: buckets.education,
      });
    }

    if (buckets.certifications.length) {
      orderedSections.push({
        heading: "CERTIFICATIONS & LANGUAGES",
        lines: buckets.certifications,
      });
    }

    const plainParts = [nameLine.toUpperCase(), contactLine, ""];
    for (const sec of orderedSections) {
      plainParts.push(sec.heading);
      plainParts.push(...sec.lines);
      plainParts.push("");
    }

    return {
      name: nameLine,
      contact: contactLine,
      sections: orderedSections,
      plainText: plainParts.join("\n").trim(),
    };
  }

  /* ---------- Pure-JS Minimal Valid ATS DOCX Builder (Zero Dependencies) ---------- */

  const CRC_TABLE = (() => {
    const tbl = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      tbl[i] = c >>> 0;
    }
    return tbl;
  })();

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function createZipUint8Array(entries) {
    const encoder = new TextEncoder();
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for (const entry of entries) {
      const nameBytes = encoder.encode(entry.name);
      const dataBytes =
        entry.content instanceof Uint8Array ? entry.content : encoder.encode(entry.content);
      const checksum = crc32(dataBytes);

      const lh = new Uint8Array(30 + nameBytes.length);
      const lv = new DataView(lh.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0, true);
      lv.setUint16(8, 0, true); // Store (uncompressed — universally supported)
      lv.setUint16(10, 0, true);
      lv.setUint16(12, 0, true);
      lv.setUint32(14, checksum, true);
      lv.setUint32(18, dataBytes.length, true);
      lv.setUint32(22, dataBytes.length, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      lh.set(nameBytes, 30);

      localParts.push(lh, dataBytes);

      const ch = new Uint8Array(46 + nameBytes.length);
      const cv = new DataView(ch.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, 0, true);
      cv.setUint16(14, 0, true);
      cv.setUint32(16, checksum, true);
      cv.setUint32(20, dataBytes.length, true);
      cv.setUint32(24, dataBytes.length, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      ch.set(nameBytes, 46);
      centralParts.push(ch);

      offset += lh.length + dataBytes.length;
    }

    const cdSize = centralParts.reduce((sum, p) => sum + p.length, 0);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    const totalLen = offset + cdSize + eocd.length;
    const out = new Uint8Array(totalLen);
    let pos = 0;
    for (const p of [...localParts, ...centralParts, eocd]) {
      out.set(p, pos);
      pos += p.length;
    }
    return out;
  }

  function makeDocxParagraph(text, opts = {}) {
    const { bold = false, sizeHalfPt = 21, spaceBefore = 0, spaceAfter = 80, borderBottom = false, indentLeft = 0 } = opts;
    const pPrParts = [`<w:spacing w:before="${spaceBefore}" w:after="${spaceAfter}"/>`];
    if (indentLeft) pPrParts.push(`<w:ind w:left="${indentLeft}"/>`);
    if (borderBottom) {
      pPrParts.push(
        `<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="3" w:color="1A2026"/></w:pBdr>`
      );
    }
    const rPrParts = [
      `<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/>`,
      `<w:sz w:val="${sizeHalfPt}"/>`,
      `<w:szCs w:val="${sizeHalfPt}"/>`,
    ];
    if (bold) rPrParts.push(`<w:b/>`);

    return (
      `<w:p><w:pPr>${pPrParts.join("")}</w:pPr>` +
      `<w:r><w:rPr>${rPrParts.join("")}</w:rPr>` +
      `<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`
    );
  }

  function buildAtsDocxBytes(plainResumeText) {
    const lines = String(plainResumeText || "")
      .replace(/\r\n/g, "\n")
      .split("\n");
    const paragraphs = [];

    let nonEmptySeen = 0;
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;

      if (nonEmptySeen === 0) {
        paragraphs.push(makeDocxParagraph(line, { bold: true, sizeHalfPt: 32, spaceAfter: 60 }));
      } else if (nonEmptySeen === 1) {
        paragraphs.push(makeDocxParagraph(line, { sizeHalfPt: 20, spaceAfter: 160 }));
      } else if (detectSectionHeading(line) || (line === line.toUpperCase() && line.length <= 42 && /[A-Z]/.test(line))) {
        paragraphs.push(
          makeDocxParagraph(line, {
            bold: true,
            sizeHalfPt: 23,
            spaceBefore: 160,
            spaceAfter: 80,
            borderBottom: true,
          })
        );
      } else if (/^[•\-*]/.test(line)) {
        paragraphs.push(makeDocxParagraph(line, { sizeHalfPt: 21, spaceAfter: 50, indentLeft: 260 }));
      } else {
        const isRole = /\b(20\d{2}|19\d{2}|present|current)\b/i.test(line) && line.length < 95;
        paragraphs.push(makeDocxParagraph(line, { bold: isRole, sizeHalfPt: 21, spaceBefore: isRole ? 90 : 0, spaceAfter: 50 }));
      }
      nonEmptySeen += 1;
    }

    const documentXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
      `<w:body>${paragraphs.join("")}` +
      `<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080"/></w:sectPr>` +
      `</w:body></w:document>`;

    const contentTypesXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
      `</Types>`;

    const relsXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
      `</Relationships>`;

    return createZipUint8Array([
      { name: "[Content_Types].xml", content: contentTypesXml },
      { name: "_rels/.rels", content: relsXml },
      { name: "word/document.xml", content: documentXml },
    ]);
  }

  function buildAtsPrintHtml(plainResumeText) {
    const esc = (s) =>
      String(s || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");

    const lines = String(plainResumeText || "").replace(/\r\n/g, "\n").split("\n");
    const htmlBlocks = [];
    let idx = 0;

    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      if (idx === 0) {
        htmlBlocks.push(`<h1>${esc(line)}</h1>`);
      } else if (idx === 1) {
        htmlBlocks.push(`<p class="contact">${esc(line)}</p>`);
      } else if (detectSectionHeading(line) || (line === line.toUpperCase() && line.length <= 42 && /[A-Z]/.test(line))) {
        htmlBlocks.push(`<h2>${esc(line)}</h2>`);
      } else if (/^[•\-*]/.test(line)) {
        htmlBlocks.push(`<p class="bullet">${esc(line)}</p>`);
      } else {
        const isRole = /\b(20\d{2}|19\d{2}|present|current)\b/i.test(line) && line.length < 95;
        htmlBlocks.push(`<p class="${isRole ? "role" : "body"}">${esc(line)}</p>`);
      }
      idx += 1;
    }

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>ATS Resume</title>
  <style>
    @page { size: A4; margin: 16mm; }
    body { font-family: Calibri, Arial, Helvetica, sans-serif; color: #111; font-size: 10.5pt; line-height: 1.42; max-width: 780px; margin: 24px auto; padding: 0 16px; }
    h1 { font-size: 18pt; margin: 0 0 4px; letter-spacing: 0.02em; }
    .contact { margin: 0 0 14px; font-size: 9.8pt; color: #333; }
    h2 { font-size: 11pt; margin: 14px 0 6px; padding-bottom: 3px; border-bottom: 1px solid #222; letter-spacing: 0.04em; }
    p { margin: 0 0 5px; }
    .role { font-weight: 700; margin-top: 8px; }
    .bullet { padding-left: 14px; text-indent: -9px; }
    .print-bar { margin-bottom: 16px; padding: 10px 14px; background: #f3f4f6; border-radius: 8px; display: flex; justify-content: space-between; align-items: center; font-size: 13px; }
    .print-bar button { padding: 7px 14px; background: #165b49; color: #fff; border: none; border-radius: 6px; cursor: pointer; font-weight: 600; }
    @media print { .print-bar { display: none; } body { margin: 0; padding: 0; max-width: none; } }
  </style>
</head>
<body>
  <div class="print-bar">
    <span>ATS-Friendly Single-Column Resume (A4)</span>
    <button onclick="window.print()">Print / Save as PDF</button>
  </div>
  ${htmlBlocks.join("\n  ")}
</body>
</html>`;
  }

  const api = {
    extractResumeFromFile,
    extractDocxText,
    auditResumeAts,
    autoFixResumeAts,
    buildAtsDocxBytes,
    buildAtsPrintHtml,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    globalScope.ElviATS = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
