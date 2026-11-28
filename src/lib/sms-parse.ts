/**
 * Bank SMS → transaction.
 *
 * Reads the text messages Telebirr (127), CBE and Bank of Abyssinia send after
 * every movement and turns each one into a structured transaction. Pure and
 * dependency-free on purpose: the in-app "Paste SMS" box and the Mac sync
 * script (scripts/sms-sync.ts, run by plain Node) both import this file.
 *
 * The parser is deliberately tolerant rather than template-exact — banks tweak
 * their wording, so it looks for the verb, the first amount after it, a date,
 * a name and a receipt reference, instead of matching whole sentences.
 */

export type SmsBank = "127" | "CBE" | "BOA";

export type SmsKind =
  | "transfer"
  | "purchase"
  | "airtime"
  | "bank_to_wallet"
  | "wallet_to_bank"
  | "other";

export type ParsedSms = {
  bank: SmsBank;
  direction: "in" | "out";
  /** Principal amount, excluding service fee / VAT. */
  amount: number;
  /** Service fee + VAT the bank charged on top (0 if none mentioned). */
  fee: number;
  /** YYYY-MM-DD when the message (or its reference) carries a date. */
  date: string | null;
  /** Who was paid / who paid, as written in the message. */
  counterparty: string | null;
  kind: SmsKind;
  /** The bank's own transaction id — globally unique, used to block re-imports. */
  receiptRef: string | null;
  receiptUrl: string | null;
  raw: string;
};

/** `tx` is set when `ok`; otherwise `reason` says why the message was left out. */
export type SmsParseResult = { ok: boolean; tx: ParsedSms | null; reason: string | null; raw: string };

const skip = (reason: string, raw: string): SmsParseResult => ({ ok: false, tx: null, reason, raw });

const NUM = String.raw`(\d[\d,]*(?:\.\d+)?)`;
const MONEY = new RegExp(String.raw`(?:ETB|Birr|Br\.?)\s*${NUM}|${NUM}\s*(?:ETB|Birr)\b`, "gi");

const toNumber = (s: string) => parseFloat(s.replace(/,/g, ""));
const pad = (n: number) => String(n).padStart(2, "0");

function validDate(y: number, m: number, d: number): string | null {
  if (!(y >= 2000 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

/** Which bank sent this? `senderHint` is the SMS sender id when known (e.g. "127"). */
export function detectBank(text: string, senderHint?: string | null): SmsBank | null {
  const hint = (senderHint ?? "").trim().toLowerCase();
  if (hint === "127" || hint.includes("telebirr")) return "127";
  if (hint.includes("cbe")) return "CBE";
  if (hint.includes("boa") || hint.includes("abyssinia")) return "BOA";

  if (/ethiotelecom\.et/i.test(text)) return "127";
  if (/cbe\.com\.et/i.test(text)) return "CBE";
  if (/bankofabyssinia/i.test(text)) return "BOA";
  if (/banking with CBE/i.test(text)) return "CBE";
  if (/E-Money|using telebirr|Ethio telecom/i.test(text)) return "127";
  if (/telebirr/i.test(text)) return "127";
  if (/\bCBE\b/.test(text)) return "CBE";
  if (/\bBoA\b|Abyssinia/i.test(text)) return "BOA";
  // A pasted message that lost its sign-off: a Telebirr transaction id has its
  // own recognisable shape (it encodes the date), unlike the banks' FT… ids.
  const ref = text.match(/transaction (?:number|no\.?|id)\s*(?:is|:)?\s*([A-Z0-9]{8,})/i)?.[1];
  if (ref && !/^FT/i.test(ref) && dateFromRef(ref)) return "127";
  return null;
}

/**
 * The date is encoded in the bank's reference, which matters because some
 * messages (CBE "has been debited…") carry no date at all.
 *   CBE / BOA:  FT + YY + day-of-year   → FT26121…  = day 121 of 2026 = 1 May
 *   Telebirr:   year letter, month letter, day in base-36 → DEC… = 12 May 2026
 */
export function dateFromRef(ref: string | null): string | null {
  if (!ref) return null;
  const ft = ref.match(/^FT(\d{2})(\d{3})/i);
  if (ft) {
    const year = 2000 + Number(ft[1]);
    const doy = Number(ft[2]);
    if (doy < 1 || doy > 366) return null;
    const dt = new Date(Date.UTC(year, 0, doy));
    if (dt.getUTCFullYear() !== year) return null;
    return `${year}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
  }
  const tb = ref.toUpperCase().match(/^([A-Z])([A-L])([1-9A-V])[A-Z0-9]{5,}$/);
  if (tb) {
    const year = 2023 + (tb[1].charCodeAt(0) - 65);
    const month = tb[2].charCodeAt(0) - 64;
    const day = parseInt(tb[3], 36);
    return validDate(year, month, day);
  }
  return null;
}

function dateFromText(text: string): string | null {
  const dmy = text.match(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/);
  if (dmy) {
    const d = validDate(Number(dmy[3]), Number(dmy[2]), Number(dmy[1]));
    if (d) return d;
  }
  const ymd = text.match(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/);
  if (ymd) {
    const d = validDate(Number(ymd[1]), Number(ymd[2]), Number(ymd[3]));
    if (d) return d;
  }
  return null;
}

/** Pull the bank's transaction id (and receipt link) out of any text. */
export function extractReceipt(text: string): { ref: string | null; url: string | null } {
  const url = text.match(/https?:\/\/[^\s<>"]+/i)?.[0]?.replace(/[.,;)]+$/, "") ?? null;
  if (url) {
    const m =
      url.match(/receipt\/([A-Za-z0-9]+)/) ||
      url.match(/[?&]id=([A-Za-z0-9]+)/) ||
      url.match(/[?&]trx=([A-Za-z0-9]+)/);
    if (m) return { ref: m[1], url };
  }
  const tn =
    text.match(/transaction (?:number|no\.?|id|ref(?:erence)?)\s*(?:is|:)?\s*([A-Z0-9]{8,})/i) ||
    text.match(/Ref(?:erence)?\.?\s*(?:No\.?)?\s*:?\s*([A-Z0-9]{8,})/i);
  if (tn) return { ref: tn[1], url };
  return { ref: null, url };
}

function cleanName(s: string | undefined | null): string | null {
  if (!s) return null;
  const name = s.replace(/\s+/g, " ").replace(/^[\s\-–:]+|[\s.,;:\-–]+$/g, "").trim();
  if (name.length < 2 || name.length > 60) return null;
  if (/ETB|Birr|https?:/i.test(name)) return null;
  if (/^[\d*\s]+$/.test(name)) return null; // an account number, not a name
  if (/^(download|your|the|my)\b/i.test(name)) return null;
  return name;
}

const NAME_END = String.raw`(?=\s*(?:\(|,|;|\bon\s+\d|\bat\s+\d|\bfrom your\b|\bto your\b|\baccount number\b|\bwith\b|\bby\b|\.\s|\.$|$))`;

function findCounterparty(after: string, direction: "in" | "out"): string | null {
  const goods = after.match(/purchased from\s+(?:\d+\s*-\s*)?(.+?)\s+on\s+\d/i);
  if (goods) return cleanName(goods[1]);

  const word = direction === "out" ? "to" : "from";
  const re = new RegExp(String.raw`\b${word}\s+(.+?)${NAME_END}`, "gi");
  let m: RegExpExecArray | null;
  while ((m = re.exec(after))) {
    const name = cleanName(m[1]);
    if (name) return name;
  }
  return null;
}

const OUT_VERB = /\b(debited|transfer+ed|paid|recharged|withdrawn|withdrew|sent)\b/i;
const IN_VERB = /\b(credited|received|deposited|refunded)\b/i;

/** Parse a single SMS. `fallbackDate` is when the message arrived, if known. */
export function parseSms(
  raw: string,
  opts: { sender?: string | null; fallbackDate?: string | null } = {},
): SmsParseResult {
  const text = raw.replace(/\s+/g, " ").trim();
  if (!text) return skip("empty", raw);

  const bank = detectBank(text, opts.sender);
  if (!bank) return skip("not from Telebirr, CBE or BOA", raw);

  if (/\b(failed|unsuccessful|declined|insufficient|not successful|reversed)\b/i.test(text)) {
    return skip("failed or reversed transaction", raw);
  }

  const out = text.match(OUT_VERB);
  const inc = text.match(IN_VERB);
  if (!out && !inc) return skip("no money movement in this message", raw);
  const outAt = out?.index ?? Infinity;
  const inAt = inc?.index ?? Infinity;
  const direction: "in" | "out" = inAt < outAt ? "in" : "out";
  const verbAt = Math.min(outAt, inAt);

  // First amount at/after the verb — earlier ones would be e.g. a balance line.
  const after = text.slice(verbAt);
  MONEY.lastIndex = 0;
  const am = MONEY.exec(after);
  if (!am) return skip("no amount found", raw);
  const amount = toNumber(am[1] ?? am[2]);
  if (!(amount > 0)) return skip("no amount found", raw);
  const rest = after.slice(am.index + am[0].length);

  let fee = 0;
  const charge = text.match(new RegExp(String.raw`(?:service\s+(?:charge|fee)|s\.\s?charge)\D{0,15}(?:ETB|Birr)\s*${NUM}`, "i"));
  if (charge) fee += toNumber(charge[1]);
  const vat = text.match(new RegExp(String.raw`VAT.{0,40}?(?:ETB|Birr)\s*${NUM}`, "i"));
  if (vat) fee += toNumber(vat[1]);
  fee = Math.round(fee * 100) / 100;

  const { ref, url } = extractReceipt(text);
  let receiptUrl = url;
  if (!receiptUrl && ref && bank === "127") {
    receiptUrl = `https://transactioninfo.ethiotelecom.et/receipt/${ref}`;
  }

  const date = dateFromText(after) ?? dateFromRef(ref) ?? opts.fallbackDate ?? null;

  let counterparty = findCounterparty(rest, direction);
  let kind: SmsKind = "transfer";
  if (/\bairtime\b|\bpackage\b|\brecharged\b/i.test(text)) {
    kind = "airtime";
    counterparty = counterparty ?? "Ethio telecom";
  } else if (/goods purchased|purchased from/i.test(text)) {
    kind = "purchase";
  } else if (bank === "127" && direction === "in" && (/to your telebirr account/i.test(text) || /bank/i.test(counterparty ?? ""))) {
    kind = "bank_to_wallet";
  } else if (bank === "127" && direction === "out" && /bank/i.test(counterparty ?? "")) {
    kind = "wallet_to_bank";
  } else if (!counterparty) {
    kind = "other";
  }

  return {
    ok: true,
    tx: { bank, direction, amount, fee, date, counterparty, kind, receiptRef: ref, receiptUrl, raw },
    reason: null,
    raw,
  };
}

/**
 * Split a pasted block holding many messages into single messages. Every bank
 * SMS opens with "Dear <name>", so that is the seam; otherwise blank lines.
 */
export function splitSmsBlob(blob: string): string[] {
  const text = blob.replace(/\r\n?/g, "\n").trim();
  if (!text) return [];
  const parts = /\bDear\s/i.test(text) ? text.split(/(?=\bDear\s)/i) : text.split(/\n\s*\n/);
  return parts.map((p) => p.trim()).filter((p) => p.length >= 20);
}

export function parseSmsBlob(
  blob: string,
  opts: { fallbackDate?: string | null } = {},
): SmsParseResult[] {
  return splitSmsBlob(blob).map((m) => parseSms(m, opts));
}
