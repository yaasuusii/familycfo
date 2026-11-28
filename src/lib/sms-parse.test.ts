import { describe, it, expect } from "vitest";
import { parseSms, parseSmsBlob, splitSmsBlob, dateFromRef, detectBank, extractReceipt } from "./sms-parse";
import { planImport, matchCategory, buildNote, refFromNotes, splitNote, toInsert, UNCATEGORIZED, type CategoryRule } from "./sms-import";

// Wording modelled on the messages each bank sends. Names and numbers are made up.
const TB_TRANSFER =
  "Dear Yasin \nYou have transferred ETB 500.00 to Abebe Kebede (2519****5678) on 09/05/2026 14:05:33. Your transaction number is DE99QHNCV5. The service fee is  ETB 1.74 and  15% VAT on the service fee is ETB 0.26. Your current E-Money Account  balance is ETB 1,234.56. To download your payment information please click this link: https://transactioninfo.ethiotelecom.et/receipt/DE99QHNCV5.\n\nThank you for using telebirr\nEthio telecom";
const TB_GOODS =
  "Dear Yasin \nYou have paid ETB 1,650.00 for goods purchased from 512345 - Shoa Supermarket on 09/05/2026 18:20:01. Your transaction number is DE97QDQBL5. Your current E-Money Account balance is ETB 84.56. To download your payment information please click this link: https://transactioninfo.ethiotelecom.et/receipt/DE97QDQBL5. Thank you for using telebirr";
const TB_AIRTIME =
  "Dear Yasin \nYou have paid ETB 25.00 for package Daily 1GB purchase made for 911223344 on 13/05/2026 08:00:10. Your transaction number is DED6VF36FG. Your current E-Money Account balance is ETB 59.56. Thank you for using telebirr";
const TB_RECEIVED =
  "Dear Yasin \nYou have received ETB 2,042.00 from Sara Ali(2519****1122) on 20/05/2026 10:11:12. Your transaction number is DEK4ABCDEF. Your current E-Money Account balance is ETB 2,101.56. Thank you for using telebirr";
const TB_FROM_BANK =
  "Dear Yasin\nYou have received ETB 10,000.00 by transaction number DEJ065WBWY on 2026-05-19 09:30:00 from Commercial Bank of Ethiopia to your telebirr Account 251911223344. Your current E-Money Account balance is ETB 12,101.56. Thank you for using telebirr";
const TB_TO_BANK =
  "Dear Yasin\nYou have transferred ETB 3,000.00 successfully from your telebirr account 251911223344 to Commercial Bank of Ethiopia account number 1000123451321 on 21/05/2026 11:00:00. Your telebirr transaction number is DEL7XYZABC and your bank transaction number is FT26141ABCDE. The service fee is ETB 5.22 and 15% VAT on the service fee is ETB 0.78. Thank you for using telebirr";
const CBE_DEBIT =
  "Dear Yasin your Account 1*****1321 has been debited with ETB 325.00. Service charge of ETB 0.50 and VAT(15%) of ETB0.08 with a total of ETB325.58. Your Current Balance is ETB 10,000.00. Thank you for Banking with CBE! https://apps.cbe.com.et:100/?id=FT261210CQTQ98501321";
const CBE_TRANSFER =
  "Dear Yasin, You have transfered ETB 1,100.00 to Ibrahim Shafi Buser on 02/05/2026 at 12:10:11 from your account 1*****1321. Your account has been debited with a S.charge of ETB 0.50 and 15% VAT of ETB0.08, with a total of ETB1100.58. Your Current Balance is ETB 8,899.42. Thank you for Banking with CBE! https://apps.cbe.com.et:100/?id=FT261220VH5L98501321";
const CBE_CREDIT =
  "Dear Yasin your Account 1*****1321 has been Credited with ETB 45,000.00 from Chipchip Plc, on 06/05/2026 at 09:00:00 with Ref No FT26126SALARY Your Current Balance is ETB 53,899.42. Thank you for Banking with CBE! https://apps.cbe.com.et:100/?id=FT26126SALARY98501321";
const CBE_DEBIT_10K =
  "Dear Yasin your Account 1*****1321 has been debited with ETB 10,000.00. Your Current Balance is ETB 43,899.42. Thank you for Banking with CBE! https://apps.cbe.com.et:100/?id=FT26139TOPUP98501321";
const BOA_DEBIT =
  "Dear Yasin, your account 5*****714 was debited with ETB 500.00. Available Balance:  ETB 2,000.00. Receipt: https://cs.bankofabyssinia.com/slip/?trx=FT26149T27BG52714 Feedback: https://cs.bankofabyssinia.com/cs/?trx=CFT26149T27BG";

const tx = (raw: string, opts = {}) => {
  const r = parseSms(raw, opts);
  if (!r.ok) throw new Error(`expected a transaction, got: ${r.reason}`);
  return r.tx;
};

describe("parseSms — Telebirr", () => {
  it("reads a person-to-person transfer", () => {
    expect(tx(TB_TRANSFER)).toMatchObject({
      bank: "127", direction: "out", amount: 500, fee: 2, date: "2026-05-09",
      counterparty: "Abebe Kebede", kind: "transfer", receiptRef: "DE99QHNCV5",
      receiptUrl: "https://transactioninfo.ethiotelecom.et/receipt/DE99QHNCV5",
    });
  });

  it("reads a shop payment and drops the merchant code", () => {
    expect(tx(TB_GOODS)).toMatchObject({
      direction: "out", amount: 1650, counterparty: "Shoa Supermarket", kind: "purchase", receiptRef: "DE97QDQBL5",
    });
  });

  it("treats a package purchase as airtime and rebuilds the receipt link from the id", () => {
    expect(tx(TB_AIRTIME)).toMatchObject({
      direction: "out", amount: 25, kind: "airtime", receiptRef: "DED6VF36FG",
      receiptUrl: "https://transactioninfo.ethiotelecom.et/receipt/DED6VF36FG",
    });
  });

  it("reads money received from a person", () => {
    expect(tx(TB_RECEIVED)).toMatchObject({
      direction: "in", amount: 2042, counterparty: "Sara Ali", kind: "transfer", date: "2026-05-20",
    });
  });

  it("recognises a top-up from the bank", () => {
    expect(tx(TB_FROM_BANK)).toMatchObject({
      direction: "in", amount: 10000, kind: "bank_to_wallet", date: "2026-05-19",
      counterparty: "Commercial Bank of Ethiopia", receiptRef: "DEJ065WBWY",
    });
  });

  it("recognises a wallet-to-bank transfer", () => {
    expect(tx(TB_TO_BANK)).toMatchObject({
      direction: "out", amount: 3000, kind: "wallet_to_bank", counterparty: "Commercial Bank of Ethiopia", fee: 6,
    });
  });
});

describe("parseSms — CBE and BOA", () => {
  it("reads a CBE debit that carries no date or name, dating it from the reference", () => {
    expect(tx(CBE_DEBIT)).toMatchObject({
      bank: "CBE", direction: "out", amount: 325, fee: 0.58, date: "2026-05-01",
      counterparty: null, kind: "other", receiptRef: "FT261210CQTQ98501321",
    });
  });

  it("reads a CBE transfer with its recipient", () => {
    expect(tx(CBE_TRANSFER)).toMatchObject({
      bank: "CBE", direction: "out", amount: 1100, date: "2026-05-02", counterparty: "Ibrahim Shafi Buser",
    });
  });

  it("reads a CBE credit as income", () => {
    expect(tx(CBE_CREDIT)).toMatchObject({
      bank: "CBE", direction: "in", amount: 45000, counterparty: "Chipchip Plc", date: "2026-05-06",
    });
  });

  it("reads a BOA debit and takes the slip reference, not the feedback link", () => {
    expect(tx(BOA_DEBIT)).toMatchObject({
      bank: "BOA", direction: "out", amount: 500, receiptRef: "FT26149T27BG52714", date: "2026-05-29",
    });
  });

  it("never mistakes the balance for the amount", () => {
    expect(tx(CBE_DEBIT).amount).toBe(325);
    expect(tx(BOA_DEBIT).amount).toBe(500);
  });
});

describe("parseSms — things that are not transactions", () => {
  it.each([
    ["an OTP", "Dear Customer, your telebirr verification code is 482913. Do not share it."],
    ["a failed payment", "Dear Yasin, your transfer of ETB 500.00 has failed due to insufficient balance. Thank you for using telebirr"],
    ["a promo", "Enjoy 20% bonus on every telebirr airtime top-up this weekend! Ethio telecom"],
    ["another sender", "Your parcel has been debited from the warehouse and sent to you."],
  ])("skips %s", (_label, text) => {
    expect(parseSms(text).ok).toBe(false);
  });

  it("uses the arrival date only when the message has none", () => {
    const noDate = "Dear Yasin your Account 1*****1321 has been debited with ETB 80.00. Thank you for Banking with CBE!";
    expect(tx(noDate, { fallbackDate: "2026-11-28" }).date).toBe("2026-11-28");
    expect(tx(CBE_DEBIT, { fallbackDate: "2026-11-28" }).date).toBe("2026-05-01");
  });

  it("trusts the sender id over the wording", () => {
    expect(detectBank("You have received ETB 5.00", "127")).toBe("127");
    expect(detectBank("Your account was debited", "BOA")).toBe("BOA");
    expect(detectBank("hello there")).toBeNull();
  });

  it("recognises a Telebirr message that lost its sign-off, from the shape of its id", () => {
    const bare = "Dear Yasin You have transferred ETB 500.00 to Abebe Kebede (2519****5678) on 09/05/2026 14:05:33. Your transaction number is DE99QHNCV5.";
    expect(tx(bare)).toMatchObject({ bank: "127", amount: 500, counterparty: "Abebe Kebede", receiptRef: "DE99QHNCV5" });
    expect(detectBank("Your transaction number is FT261210CQTQ98501321")).toBeNull();
  });
});

describe("dateFromRef", () => {
  // Checked against rows already in the database (reference → recorded date).
  it.each([
    ["FT261210CQTQ98501321", "2026-05-01"],
    ["FT261220VH5L98501321", "2026-05-02"],
    ["FT26133QBPLC98501321", "2026-05-13"],
    ["DE14FFIR86", "2026-05-01"],
    ["DEC7UFL74P", "2026-05-12"],
    ["DEJ065WBWY", "2026-05-19"],
    ["DEO5AZHWAV", "2026-05-24"],
    ["DF27JR1CSZ", "2026-06-02"],
  ])("%s → %s", (ref, date) => {
    expect(dateFromRef(ref)).toBe(date);
  });

  it("returns null for anything it cannot read", () => {
    expect(dateFromRef(null)).toBeNull();
    expect(dateFromRef("FT26999XXXX")).toBeNull();
    expect(dateFromRef("12345678")).toBeNull();
  });
});

describe("splitSmsBlob", () => {
  it("splits a pasted run of messages on each greeting", () => {
    const blob = [TB_TRANSFER, CBE_DEBIT, BOA_DEBIT].join("\n");
    expect(splitSmsBlob(blob)).toHaveLength(3);
    const parsed = parseSmsBlob(blob);
    expect(parsed.map((p) => p.ok && p.tx.bank)).toEqual(["127", "CBE", "BOA"]);
  });

  it("returns nothing for empty input", () => {
    expect(splitSmsBlob("  \n ")).toEqual([]);
  });
});

describe("planImport", () => {
  const rules: CategoryRule[] = [
    { keyword: "ibrahim shafi buser", category: "Grocery", match_type: "recipient" },
    { keyword: "supermarket", category: "Grocery", match_type: "keyword" },
    { keyword: "meat", category: "Grocery", match_type: "keyword" },
  ];
  const plan = (msgs: string[], existingRefs = new Set<string>()) =>
    planImport(msgs.map((m) => tx(m)), { existingRefs, rules, fallbackDate: "2026-11-28" });

  it("categorises by exact recipient, then by keyword, then by kind", () => {
    const [transfer, goods, airtime, unknown] = plan([CBE_TRANSFER, TB_GOODS, TB_AIRTIME, TB_TRANSFER]);
    expect(transfer).toMatchObject({ category: "Grocery", matchedBy: "recipient" });
    expect(goods).toMatchObject({ category: "Grocery", matchedBy: "keyword" });
    expect(airtime).toMatchObject({ category: "Phone & Internet", matchedBy: "kind" });
    expect(unknown).toMatchObject({ category: UNCATEGORIZED, matchedBy: null });
  });

  it("matches keywords on whole words only", () => {
    const t = { ...tx(TB_TRANSFER), counterparty: "Meatu Trading" };
    expect(matchCategory(rules, t).category).toBe(UNCATEGORIZED);
    expect(matchCategory(rules, { ...t, counterparty: "Fresh Meat House" }).category).toBe("Grocery");
  });

  it("marks references already in the database as duplicates", () => {
    const rows = plan([TB_TRANSFER, CBE_DEBIT], new Set(["DE99QHNCV5"]));
    expect(rows.map((r) => r.status)).toEqual(["duplicate", "new"]);
  });

  it("marks the same message pasted twice as a duplicate", () => {
    expect(plan([TB_TRANSFER, TB_TRANSFER]).map((r) => r.status)).toEqual(["new", "duplicate"]);
  });

  it("pairs a bank debit with the matching Telebirr top-up as a self-transfer", () => {
    const [debit, topup, other] = plan([CBE_DEBIT_10K, TB_FROM_BANK, CBE_DEBIT]);
    expect(debit).toMatchObject({ table: "expenses", is_self_transfer: true, category: "Transfer" });
    expect(topup).toMatchObject({ table: "income", is_self_transfer: true });
    expect(other.is_self_transfer).toBe(false);
  });

  it("treats an unpaired bank top-up as own money but leaves the bank side for review", () => {
    const [topup] = plan([TB_FROM_BANK]);
    expect(topup).toMatchObject({ table: "income", is_self_transfer: true });
  });

  it("routes money in to income and money out to expenses", () => {
    const rows = plan([CBE_CREDIT, TB_RECEIVED, BOA_DEBIT]);
    expect(rows.map((r) => r.table)).toEqual(["income", "income", "expenses"]);
    expect(rows[0]).toMatchObject({ source: "Other", payment_method: "CBE", amount: 45000 });
  });

  it("builds the row the tables expect", () => {
    const [row] = plan([TB_GOODS]);
    expect(toInsert(row, "user-1")).toEqual({
      user_id: "user-1", date: "2026-05-09", amount: 1650, payment_method: "127",
      notes: "Shoa Supermarket · https://transactioninfo.ethiotelecom.et/receipt/DE97QDQBL5",
      is_self_transfer: false, is_auto_generated: true, category: "Grocery",
    });
  });
});

describe("notes", () => {
  it("keeps the reference recoverable from the stored note", () => {
    for (const m of [TB_TRANSFER, TB_AIRTIME, CBE_DEBIT, BOA_DEBIT]) {
      const t = tx(m);
      expect(refFromNotes(buildNote(t))).toBe(t.receiptRef);
    }
  });

  it("reads references out of the older link-only notes", () => {
    expect(refFromNotes("https://transactioninfo.ethiotelecom.et/receipt/DE14FFIR86")).toBe("DE14FFIR86");
    expect(refFromNotes("https://apps.cbe.com.et:100/?id=FT261210CQTQ98501321")).toBe("FT261210CQTQ98501321");
    expect(refFromNotes("lunch with team")).toBeNull();
  });

  it("splits a note into its name and its link", () => {
    expect(splitNote("Abebe Kebede · https://x.et/receipt/AB12")).toEqual({ text: "Abebe Kebede", url: "https://x.et/receipt/AB12" });
    expect(splitNote("https://x.et/receipt/AB12")).toEqual({ text: "", url: "https://x.et/receipt/AB12" });
    expect(splitNote("lunch")).toEqual({ text: "lunch", url: null });
    expect(splitNote(null)).toEqual({ text: "", url: null });
  });

  it("extracts a receipt reference from a bare transaction number", () => {
    expect(extractReceipt("Your transaction number is DED6VF36FG. Thanks")).toEqual({ ref: "DED6VF36FG", url: null });
  });
});
