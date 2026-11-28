import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import Inbox from "./Inbox";

const importRows = vi.fn();
const inboxItems = vi.fn(() => [] as unknown[]);

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "user-1" } }) }));
vi.mock("@/hooks/useFinanceData", () => ({
  useCategories: () => ({ data: [{ id: "c1", name: "Grocery" }, { id: "c2", name: "Family" }] }),
  useCategoryRules: () => ({ data: [{ keyword: "shoa supermarket", category: "Grocery", match_type: "recipient" }] }),
}));
vi.mock("@/hooks/useSmsInbox", () => ({
  useInbox: () => ({ data: inboxItems(), isLoading: false }),
  fetchExistingRefs: async () => new Set(["DE99QHNCV5"]),
  importRows: (...a: unknown[]) => importRows(...a),
}));

const SMS = [
  "Dear Yasin You have transferred ETB 500.00 to Abebe Kebede (2519****5678) on 09/05/2026 14:05:33. Your transaction number is DE99QHNCV5.",
  "Dear Yasin You have paid ETB 1,650.00 for goods purchased from 512345 - Shoa Supermarket on 09/05/2026 18:20:01. Your transaction number is DE97QDQBL5.",
  "Dear Yasin your Account 1*****1321 has been debited with ETB 325.00. Thank you for Banking with CBE! https://apps.cbe.com.et:100/?id=FT261210CQTQ98501321",
  "Dear Customer, your telebirr verification code is 482913.",
].join("\n");

const show = () =>
  render(<QueryClientProvider client={new QueryClient()}><Inbox /></QueryClientProvider>);

beforeEach(() => {
  importRows.mockReset().mockResolvedValue({ added: 2, duplicates: 0, failed: [] });
  inboxItems.mockReset().mockReturnValue([]);
});

describe("Inbox", () => {
  it("shows the empty state when nothing is waiting", () => {
    show();
    expect(screen.getByText("Nothing to review")).toBeInTheDocument();
  });

  it("lists waiting payments with who was paid and a receipt link", () => {
    inboxItems.mockReturnValue([
      { id: "e1", amount: 500, date: "2026-11-26", payment_method: "127", category: "Uncategorized",
        notes: "Abebe Kebede · https://transactioninfo.ethiotelecom.et/receipt/DKQ9QHNCV5" },
      { id: "e2", amount: 750, date: "2026-11-26", payment_method: "BOA", category: "Uncategorized",
        notes: "https://cs.bankofabyssinia.com/slip/?trx=FT26330T27BG52714" },
    ]);
    show();
    expect(screen.getByRole("tab", { name: "To review (2)" })).toBeInTheDocument();
    expect(screen.getByText("Abebe Kebede")).toBeInTheDocument();
    expect(screen.getByText("Always use it for Abebe Kebede")).toBeInTheDocument();
    expect(screen.getByText("BOA payment — no name in the message")).toBeInTheDocument();
    expect(screen.getAllByText("View receipt")).toHaveLength(2);
    expect(screen.getByText(/2 payments · ETB 1,250\.00/)).toBeInTheDocument();
  });

  it("reads pasted messages, flags the saved one, and saves only the new ones", async () => {
    show();
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Paste messages" }));
    fireEvent.change(await screen.findByLabelText("Bank messages"), { target: { value: SMS } });
    fireEvent.click(screen.getByRole("button", { name: "Read messages" }));

    expect(await screen.findByText("2 new")).toBeInTheDocument();
    expect(screen.getByText("1 already saved · 1 not transactions")).toBeInTheDocument();
    expect(screen.getByText("Shoa Supermarket")).toBeInTheDocument();
    expect(screen.getByText("already saved")).toBeInTheDocument();
    expect(screen.getByText("No name in the message")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Save 2" }));
    await waitFor(() => expect(importRows).toHaveBeenCalledTimes(1));
    const [rows, userId] = importRows.mock.calls[0];
    expect(userId).toBe("user-1");
    expect(rows.map((r: { key: string; category: string }) => [r.key, r.category])).toEqual([
      ["DE97QDQBL5", "Grocery"],
      ["FT261210CQTQ98501321", "Uncategorized"],
    ]);
  });
});
