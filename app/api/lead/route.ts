import { NextRequest, NextResponse, after } from "next/server";
import crypto from "crypto";

interface LeadPayload {
  name: string;
  phone: string;
  address?: string;
  viloyat?: string;
  comment?: string;
  fbp?: string;
  fbc?: string;
  userAgent?: string;
  pageUrl?: string;
  // Xalqaro forma maydonlari
  platforma?: string;
  davlat?: string;
  bog_lanish_vaqti?: string;
  contact_value?: string;
  product?: string;
  source?: string;
  // YANGI: Pixel bilan deduplikatsiya uchun
  event_id?: string;
  // Reklama manbasi (UTM + FB ad_id), lib/attribution.ts dan
  attribution?: Record<string, string | number | undefined>;
}

// Viloyat nomi → amoCRM enum_id mapping
const VILOYAT_ENUM_IDS: Record<string, number> = {
  "Toshkent": 622167,
  "Andijon": 622169,
  "Farg'ona": 622171,
  "Sirdaryo": 622173,
  "Jizzax": 622175,
  "Samarqand": 622177,
  "Qashqadaryo": 622179,
  "Surxondaryo": 622181,
  "Buxoro": 622183,
  "Xorazm": 622185,
  "Qoraqalpog'iston": 622187,
  "Namangan": 165431,
};

const VILOYAT_TO_CITY: Record<string, string> = {
  "Toshkent": "tashkent",
  "Andijon": "andijan",
  "Farg'ona": "fergana",
  "Sirdaryo": "sirdaryo",
  "Jizzax": "jizzakh",
  "Samarqand": "samarkand",
  "Qashqadaryo": "qashqadaryo",
  "Surxondaryo": "surxondaryo",
  "Buxoro": "bukhara",
  "Xorazm": "khorezm",
  "Qoraqalpog'iston": "karakalpakstan",
  "Namangan": "namangan",
  "Navoiy": "navoi",
};

const VILOYAT_FIELD_ID = 316123;
// amoCRM lid maydoni "FB Ad ID" (marketing nazorat tizimi, 18.09.2026)
const FB_AD_ID_FIELD_ID = 1029159;
const UTM_CODES: Record<string, string> = {
  utm_source: "UTM_SOURCE",
  utm_medium: "UTM_MEDIUM",
  utm_campaign: "UTM_CAMPAIGN",
  utm_term: "UTM_TERM",
  utm_content: "UTM_CONTENT",
};

function cleanAttribution(a: LeadPayload["attribution"]): Record<string, string> {
  const out: Record<string, string> = {};
  if (!a || typeof a !== "object") return out;
  for (const k of [...Object.keys(UTM_CODES), "ad_id", "landing"]) {
    const v = a[k];
    if (v !== undefined && v !== null && String(v).trim()) out[k] = String(v).trim().slice(0, 250);
  }
  if (out.ad_id && !/^\d{5,25}$/.test(out.ad_id)) delete out.ad_id;
  return out;
}

export async function POST(req: NextRequest) {
  try {
    const body: LeadPayload = await req.json();
    const {
      name,
      phone,
      address,
      viloyat,
      comment,
      fbp,
      fbc,
      userAgent,
      pageUrl,
      platforma,
      davlat,
      bog_lanish_vaqti,
      contact_value,
      product,
      source,
      event_id, // YANGI: brauzerdan keladi (Pixel bilan dedup uchun)
    } = body;
    const attribution = cleanAttribution(body.attribution);

    // SINOV REJIMI: to'g'ri kalit bilan kelgan so'rov Meta'ga event yubormaydi va
    // Telegram xabari menejerlar guruhiga emas, TELEGRAM_TEST_CHAT_ID ga boradi.
    const isTest =
      !!process.env.LEAD_TEST_KEY && req.headers.get("x-lead-test-key") === process.env.LEAD_TEST_KEY;

    if (!name || !phone) {
      return NextResponse.json({ error: "Ism va telefon majburiy" }, { status: 400 });
    }

    const clientIp =
      req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      req.headers.get("x-real-ip") ||
      "127.0.0.1";

    // Xalqaro forma uchun comment yaratish
    let finalComment = comment || "";
    if (source === "forma") {
      const parts: string[] = [];
      if (platforma) parts.push(`📱 Platforma: ${platforma}`);
      if (contact_value) parts.push(`👤 Username/Raqam: ${contact_value}`);
      if (davlat) parts.push(`🌍 Davlat: ${davlat}`);
      if (bog_lanish_vaqti) parts.push(`⏰ Qulay vaqt: ${bog_lanish_vaqti}`);
      if (product) parts.push(`📦 Mahsulot: ${product}`);
      parts.push(`🔗 Manba: forma sahifasi (xorijdan)`);
      finalComment = parts.join("\n");
    }

    // Ichki bozor (zayavka) uchun comment
    if (source === "zayavka") {
      const parts: string[] = [];
      if (bog_lanish_vaqti) parts.push(`⏰ Qulay vaqt: ${bog_lanish_vaqti}`);
      if (product) parts.push(`📦 Mahsulot: ${product}`);
      parts.push(`🔗 Manba: zayavka sahifasi (ichki bozor)`);
      finalComment = parts.join("\n");
    }

    // DAMBER OS (o'z CRM) uchun lid ma'lumoti. capi_site=1 — Meta Lead'ni sayt o'zi yuboradi, DAMBER OS takror yubormaydi.
    const osPayload = {
      name, phone,
      source: "massajor", site: "massajor", form: source, page_url: pageUrl, landing: attribution.landing,
      ip: clientIp, user_agent: userAgent, event_id, fbp, fbc,
      utm_source: attribution.utm_source, utm_medium: attribution.utm_medium, utm_campaign: attribution.utm_campaign,
      utm_content: attribution.utm_content, utm_term: attribution.utm_term, fb_ad_id: attribution.ad_id,
      country: davlat, region: viloyat, product, platforma, contact_value, bog_lanish_vaqti,
      note: [isTest ? "SINOV so'rovi" : "", address ? `Manzil: ${address}` : "", source === "forma" || source === "zayavka" ? "" : comment || ""].filter(Boolean).join("\n"),
      capi_site: !isTest && process.env.META_PIXEL_ID && process.env.META_ACCESS_TOKEN ? "1" : undefined,
    };

    // LEAD_TARGET=os (amoCRM'dan to'liq o'tish kuni): lid AVVAL DAMBER OS'ga yoziladi, amoCRM chaqirilmaydi.
    // DAMBER OS javob bermasa — lid yo'qolmasin deb eski yo'l (amoCRM) ishlaydi. Env qo'yilmagan bo'lsa — hozirgidek (amoCRM asosiy + DAMBER OS nusxa).
    const osPrimary = process.env.LEAD_TARGET === "os" && !!process.env.DAMBER_OS_LEAD_KEY;
    const osResult: any = osPrimary ? await sendToDamberOs(osPayload, 6000) : null;
    const osOk = !!osResult?.ok && !!osResult?.lead_id;

    // 1-QADAM: AmoCRM'ga yuborish
    let amoResult: any = null;
    if (!osOk) try {
      amoResult = await createAmoCRMLead({
        name,
        phone,
        address: address || viloyat || davlat || "",
        viloyat: viloyat || "",
        comment: finalComment,
        fbp,
        fbc,
        clientIp,
        userAgent: userAgent || "",
        attribution,
      });
    } catch (amoErr: any) {
      console.error("[AMOCRM XATO]", amoErr.message);
      amoResult = { error: amoErr.message };
    }

    // 1b: DAMBER OS'ga nusxa (o'tish davri) — javobdan keyin, xato bo'lsa ham hech narsaga ta'sir qilmaydi
    if (!osOk) mirrorToDamberOs({ ...osPayload, amocrm_lead_id: amoResult?.leadId, amocrm_contact_id: amoResult?.contactId });

    // 2-QADAM: Meta'ga yuborish
    let metaResult: any = null;
    try {
      if (isTest) throw new Error("sinov rejimi: Meta'ga yuborilmadi");
      metaResult = await sendToMetaCAPI({
        name,
        phone,
        viloyat: viloyat || "",
        fbp,
        fbc,
        clientIp,
        userAgent: userAgent || "",
        pageUrl: pageUrl || process.env.NEXT_PUBLIC_SITE_URL || "",
        // DAMBER OS asosiy bo'lsa external_id = os_c<mijoz> (DAMBER OS Purchase hodisasi ham shuni yuboradi)
        contactId: osOk ? String(osResult.external_id || `os_c${osResult.customer_id}`) : amoResult?.contactId ? String(amoResult.contactId) : "",
        leadId: osOk ? `os${osResult.lead_id}` : amoResult?.leadId ? String(amoResult.leadId) : "",
        eventId: event_id, // YANGI: brauzerdan kelgan event_id
      });
    } catch (metaErr: any) {
      console.error("[META XATO]", metaErr.message);
      metaResult = { error: metaErr.message };
    }

    // 3-QADAM: Telegram'ga yuborish (yangi!)
    try {
      await sendToTelegram({
        name,
        phone,
        platforma,
        contact_value,
        davlat,
        bog_lanish_vaqti,
        product,
        source: source || "noma'lum",
        amoLeadId: amoResult?.leadId,
        osLeadId: osOk ? osResult.lead_id : undefined,
        attribution,
        chatId: isTest ? process.env.TELEGRAM_TEST_CHAT_ID : undefined,
      });
    } catch (tgErr: any) {
      console.error("[TELEGRAM XATO]", tgErr.message);
      // Telegram xato bo'lsa ham, lid muvaffaqiyatli hisoblanadi
    }

    if (!osOk && amoResult?.error && metaResult?.error) {
      return NextResponse.json(
        { error: "Xizmat vaqtincha ishlamayapti, iltimos qayta urining" },
        { status: 500 }
      );
    }

    return NextResponse.json({ success: true, meta: metaResult, amo: amoResult, ...(osPrimary ? { os: osResult } : {}) });
  } catch (err: any) {
    console.error("[LEAD API ERROR]", err);
    return NextResponse.json({ error: err.message || "Server xatoligi" }, { status: 500 });
  }
}

// YANGI FUNKSIYA: Telegram guruhga lid yuborish
async function sendToTelegram(data: {
  name: string;
  phone: string;
  platforma?: string;
  contact_value?: string;
  davlat?: string;
  bog_lanish_vaqti?: string;
  product?: string;
  source: string;
  amoLeadId?: number;
  osLeadId?: number;
  attribution?: Record<string, string>;
  chatId?: string;
}) {
  const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
  const CHAT_ID = data.chatId || process.env.TELEGRAM_CHAT_ID;

  if (!BOT_TOKEN || !CHAT_ID) {
    console.warn("[TELEGRAM] credentials yo'q, o'tkazib yuborildi");
    return { skipped: true };
  }

  // Manba turini aniqlash
  let sourceLabel = "Noma'lum manba";
  if (data.source === "forma") sourceLabel = "🌍 Xorijdan (forma)";
  else if (data.source === "zayavka") sourceLabel = "🇺🇿 Ichki bozor (zayavka)";

  // Xabar matnini tayyorlash
  const lines: string[] = [
    `🆕 <b>YANGI LID!</b>`,
    ``,
    `👤 <b>Ism:</b> ${escapeHtml(data.name)}`,
    `📞 <b>Aloqa:</b> ${escapeHtml(data.phone)}`,
  ];

  if (data.platforma) {
    lines.push(`📱 <b>Platforma:</b> ${escapeHtml(data.platforma)}`);
  }

  if (data.davlat) {
    lines.push(`🌐 <b>Davlat:</b> ${escapeHtml(data.davlat)}`);
  }

  if (data.bog_lanish_vaqti) {
    lines.push(`⏰ <b>Qulay vaqt:</b> ${escapeHtml(data.bog_lanish_vaqti)}`);
  }

  if (data.product) {
    lines.push(`📦 <b>Mahsulot:</b> ${escapeHtml(data.product)}`);
  }

  lines.push(``);
  lines.push(`🔗 <b>Manba:</b> ${sourceLabel}`);

  if (data.attribution?.utm_campaign || data.attribution?.utm_content) {
    lines.push(
      `📣 <b>Reklama:</b> ${escapeHtml(
        [data.attribution.utm_campaign, data.attribution.utm_content].filter(Boolean).join(" / ")
      )}`
    );
  }

  if (data.amoLeadId) {
    lines.push(`🆔 <b>AmoCRM ID:</b> ${data.amoLeadId}`);
  }
  if (data.osLeadId) {
    lines.push(`🆔 <b>DAMBER OS:</b> #${data.osLeadId}`);
  }

  const message = lines.join("\n");

  const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: CHAT_ID,
      text: message,
      parse_mode: "HTML",
      disable_web_page_preview: true,
    }),
  });

  const result = await res.json();
  if (!res.ok) {
    console.error("[TELEGRAM ERROR]", result);
    throw new Error(`Telegram API xatosi: ${result.description || "unknown"}`);
  }

  console.log("[TELEGRAM] ✅ Lid guruhga yuborildi");
  return result;
}

// HTML belgilarni escape qilish (xavfsizlik uchun)
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

async function sendToMetaCAPI(data: {
  name: string;
  phone: string;
  viloyat: string;
  fbp?: string;
  fbc?: string;
  clientIp: string;
  userAgent: string;
  pageUrl: string;
  contactId: string;
  leadId: string;
  eventId?: string; // YANGI
}) {
  const PIXEL_ID = process.env.META_PIXEL_ID;
  const ACCESS_TOKEN = process.env.META_ACCESS_TOKEN;

  if (!PIXEL_ID || !ACCESS_TOKEN) {
    console.warn("[META CAPI] credentials yo'q, o'tkazib yuborildi");
    return { skipped: true };
  }

  const hash = (value: string) =>
    crypto.createHash("sha256").update(value.toLowerCase().trim()).digest("hex");

  const normalizedPhone = data.phone.replace(/[\s\-\(\)\+]/g, "");

  const nameParts = data.name.trim().split(/\s+/);
  const firstName = nameParts[0] || "";
  const lastName = nameParts.slice(1).join(" ");

  const userData: Record<string, any> = {
    ph: [hash(normalizedPhone)],
    client_ip_address: data.clientIp,
    client_user_agent: data.userAgent,
    country: [hash("uz")],
  };

  if (firstName) userData.fn = [hash(firstName)];
  if (lastName) userData.ln = [hash(lastName)];

  const city = VILOYAT_TO_CITY[data.viloyat];
  if (city) userData.ct = [hash(city)];

  if (data.contactId) {
    userData.external_id = [hash(data.contactId)];
  }

  if (data.fbp) userData.fbp = data.fbp;
  if (data.fbc) userData.fbc = data.fbc;

  // MUHIM: event_id brauzerdan keladi (Pixel bilan dedup uchun)
  // Agar yo'q bo'lsa, fallback sifatida leadId yoki timestamp ishlatamiz
  const finalEventId =
    data.eventId || (data.leadId ? `lead_${data.leadId}` : `lead_${Date.now()}`);

  const payload = {
    data: [
      {
        event_name: "Lead",
        event_time: Math.floor(Date.now() / 1000),
        event_id: finalEventId, // Pixel bilan bir xil bo'lishi kerak (dedup)
        event_source_url: data.pageUrl,
        action_source: "website",
        user_data: userData,
        // YANGI: Meta diagnostikasi valyutani talab qiladi
        custom_data: {
          currency: "UZS",
          value: 185000,
        },
      },
    ],
    ...(process.env.META_TEST_EVENT_CODE
      ? { test_event_code: process.env.META_TEST_EVENT_CODE }
      : {}),
  };

  console.log("[META CAPI] event_id:", finalEventId);
  console.log("[META CAPI] user_data keys:", Object.keys(userData));

  const res = await fetch(
    `https://graph.facebook.com/v19.0/${PIXEL_ID}/events?access_token=${ACCESS_TOKEN}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );

  const result = await res.json();
  if (!res.ok) {
    console.error("[META CAPI ERROR]", result);
    return { error: result };
  }

  console.log("[META CAPI] ✅ Lead event yuborildi");
  return result;
}

async function createAmoCRMLead(data: {
  name: string;
  phone: string;
  address: string;
  viloyat: string;
  comment: string;
  fbp?: string;
  fbc?: string;
  clientIp?: string;
  userAgent?: string;
  attribution?: Record<string, string>;
}) {
  const DOMAIN = process.env.AMOCRM_DOMAIN;
  const ACCESS_TOKEN = process.env.AMOCRM_ACCESS_TOKEN;
  const FIELD_FBP = process.env.AMOCRM_FIELD_FBP;
  const FIELD_FBC = process.env.AMOCRM_FIELD_FBC;
  const FIELD_IP = process.env.AMOCRM_FIELD_IP;
  const FIELD_USER_AGENT = process.env.AMOCRM_FIELD_USER_AGENT;
  const PIPELINE_ID = process.env.AMOCRM_PIPELINE_ID
    ? parseInt(process.env.AMOCRM_PIPELINE_ID)
    : null;

  if (!DOMAIN || !ACCESS_TOKEN) {
    console.warn("[AMOCRM] credentials yo'q, o'tkazib yuborildi");
    return { skipped: true };
  }

  const baseUrl = `https://${DOMAIN}`;
  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${ACCESS_TOKEN}`,
  };

  const contactCustomFields: any[] = [
    {
      field_code: "PHONE",
      values: [{ value: data.phone, enum_code: "WORK" }],
    },
  ];

  const leadCustomFields: any[] = [];

  if (data.viloyat && VILOYAT_ENUM_IDS[data.viloyat]) {
    leadCustomFields.push({
      field_id: VILOYAT_FIELD_ID,
      values: [{ enum_id: VILOYAT_ENUM_IDS[data.viloyat] }],
    });
  }

  if (FIELD_FBP && data.fbp) {
    leadCustomFields.push({
      field_id: parseInt(FIELD_FBP),
      values: [{ value: data.fbp }],
    });
  }

  if (FIELD_FBC && data.fbc) {
    leadCustomFields.push({
      field_id: parseInt(FIELD_FBC),
      values: [{ value: data.fbc }],
    });
  }

  if (FIELD_IP && data.clientIp) {
    leadCustomFields.push({
      field_id: parseInt(FIELD_IP),
      values: [{ value: data.clientIp }],
    });
  }

  if (FIELD_USER_AGENT && data.userAgent) {
    leadCustomFields.push({
      field_id: parseInt(FIELD_USER_AGENT),
      values: [{ value: data.userAgent }],
    });
  }

  const attr = data.attribution || {};
  for (const [k, code] of Object.entries(UTM_CODES)) {
    if (attr[k]) leadCustomFields.push({ field_code: code, values: [{ value: attr[k] }] });
  }
  if (attr.ad_id) {
    leadCustomFields.push({ field_id: FB_AD_ID_FIELD_ID, values: [{ value: attr.ad_id }] });
  }

  const unsortedPayload = [{
    source_name: "Website",
    source_uid: `web_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    ...(PIPELINE_ID ? { pipeline_id: PIPELINE_ID } : {}),
    metadata: {
      form_id: "website_form",
      form_name: "Website Lead Form",
      form_page: process.env.NEXT_PUBLIC_SITE_URL || "https://massajor.uz",
      ip: data.clientIp || "127.0.0.1",
      form_sent_at: Math.floor(Date.now() / 1000),
      referer: process.env.NEXT_PUBLIC_SITE_URL || "https://massajor.uz",
    },
    _embedded: {
      leads: [{
        name: `${data.name} - ${data.phone}`,
        ...(PIPELINE_ID ? { pipeline_id: PIPELINE_ID } : {}),
        ...(leadCustomFields.length > 0 ? { custom_fields_values: leadCustomFields } : {}),
      }],
      contacts: [{
        name: data.name,
        custom_fields_values: contactCustomFields,
      }],
    },
  }];

  const unsortedRes = await fetch(`${baseUrl}/api/v4/leads/unsorted/forms`, {
    method: "POST",
    headers,
    body: JSON.stringify(unsortedPayload),
  });

  const unsortedData = await unsortedRes.json();
  if (!unsortedRes.ok) {
    console.error("[AMOCRM UNSORTED XATOLIK]", JSON.stringify(unsortedData, null, 2));
    throw new Error("AmoCRM Неразобранное ga lid yaratishda xatolik");
  }

  const unsortedItem = unsortedData?._embedded?.unsorted?.[0];
  const leadId = unsortedItem?._embedded?.leads?.[0]?.id;
  const contactId = unsortedItem?._embedded?.contacts?.[0]?.id;

  console.log("[AMOCRM] Неразобранное'ga lid tushdi! ID:", leadId, "Viloyat:", data.viloyat);

  if (leadId && data.comment) {
    try {
      const noteText = [
        `Mijoz: ${data.name}`,
        `Telefon: ${data.phone}`,
        data.viloyat ? `Viloyat: ${data.viloyat}` : "",
        attr.utm_campaign || attr.utm_content
          ? `Reklama: ${[attr.utm_campaign, attr.utm_term, attr.utm_content].filter(Boolean).join(" / ")}`
          : "",
        data.comment ? `\n${data.comment}` : "",
      ].filter(Boolean).join("\n");

      await fetch(`${baseUrl}/api/v4/leads/${leadId}/notes`, {
        method: "POST",
        headers,
        body: JSON.stringify([{
          note_type: "common",
          params: { text: noteText },
        }]),
      });
      console.log("[AMOCRM] Izoh qo'shildi");
    } catch (err) {
      console.warn("[AMOCRM] Izoh qo'shishda xatolik:", err);
    }
  }

  return { leadId, contactId };
}

// DAMBER OS (o'z CRM tizimimiz) — o'tish davrida lid amoCRM'ga HAM, DAMBER OS'ga HAM tushadi (Sherzod, 30.11.2026).
// Kalit: DAMBER_OS_LEAD_KEY (Vercel env). 3 soniya kutadi, xato bo'lsa faqat log — amoCRM/Meta/Telegram va javobga ta'sir qilmaydi.
function mirrorToDamberOs(payload: Record<string, unknown>) {
  if (!process.env.DAMBER_OS_LEAD_KEY) return;
  const send = async () => { await sendToDamberOs(payload, 3000); };
  try {
    after(send);
  } catch {
    void send();
  }
}

// DAMBER OS /api/lead-in ga yuborish. Javob: { ok, lead_id, customer_id, menejer, ... } yoki null (xato/timeout — faqat log).
async function sendToDamberOs(payload: Record<string, unknown>, timeoutMs: number): Promise<any> {
  const key = process.env.DAMBER_OS_LEAD_KEY;
  if (!key) return null;
  try {
    const res = await fetch(process.env.DAMBER_OS_LEAD_URL || "https://damber-os.vercel.app/api/lead-in", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-lead-key": key },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) console.error("[DAMBER OS] javob", res.status);
    return await res.json().catch(() => null);
  } catch (e: any) {
    console.error("[DAMBER OS XATO]", e?.message);
    return null;
  }
}
