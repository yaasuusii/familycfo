import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import DollarBook from "./DollarBook";

// The database answers "that table is not there" (the migration has not been
// applied), so the page must fall back to practice mode instead of crashing.
vi.mock("@/integrations/supabase/client", () => {
  const missing = { data: null, error: { code: "PGRST205", message: "Could not find the table" } };
  const builder: Record<string, unknown> = {};
  builder.select = () => builder;
  builder.order = () => builder;
  builder.range = () => Promise.resolve(missing);
  return { supabase: { from: () => builder } };
});

const show = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <DollarBook />
    </QueryClientProvider>,
  );

const type = (label: RegExp | string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

async function ready() {
  show();
  await waitFor(() => expect(screen.getByText("Not switched on yet — practice only")).toBeInTheDocument());
}

describe("Dollar book page", () => {
  it("says plainly that nothing is saved when the tables are missing", async () => {
    await ready();
    expect(screen.getByText(/nothing you type is saved/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save (practice only)" })).toBeDisabled();
  });

  it("blank closing numbers stay blank and show no profit", async () => {
    await ready();
    expect(screen.getByLabelText("Dollars left (USD)")).toHaveValue("");
    expect(screen.getByLabelText("Birr in hand (ETB)")).toHaveValue("");
    expect(screen.getByLabelText("Birr not collected yet (ETB)")).toHaveValue("");
    expect(screen.queryByTestId("profit")).not.toBeInTheDocument();
    expect(screen.getByTestId("day-result")).toHaveTextContent(
      "No profit shown yet. Still blank: dollars left, birr in hand, birr not collected.",
    );

    // Two of three typed: still no profit, and the blank one is named.
    type("Dollars left (USD)", "800");
    type("Birr in hand (ETB)", "63150");
    expect(screen.queryByTestId("profit")).not.toBeInTheDocument();
    expect(screen.getByTestId("day-result")).toHaveTextContent("Still blank: birr not collected.");
  });

  it("the worked example typed in shows profit 2,600", async () => {
    await ready();
    expect(screen.getByTestId("opening")).toHaveTextContent("USD 1,000 · ETB 30,000 · ETB 0 not collected");

    type("Dollars left (USD)", "800");
    type("Birr in hand (ETB)", "63,150");
    type("Birr not collected yet (ETB)", "5850");

    expect(screen.getByTestId("profit")).toHaveTextContent("2,600");
    const result = screen.getByTestId("day-result");
    expect(result).toHaveTextContent("USD 200");
    expect(result).toHaveTextContent("ETB 36,400");
    expect(result).toHaveTextContent("ETB 39,000");
    expect(result).toHaveTextContent("USD 200 × 182");
  });

  it("a count shows short or matches", async () => {
    await ready();
    type("Dollars left (USD)", "800");
    type("Birr in hand (ETB)", "63150");
    type("Birr not collected yet (ETB)", "5850");

    fireEvent.click(screen.getByText("How many bookings (optional)"));
    type("Wafid", "20");
    const check = screen.getByTestId("count-check");
    expect(check).toHaveTextContent("Birr: should be ETB 39,000");
    expect(check).toHaveTextContent("matches");

    type("Birr in hand (ETB)", "62950");
    expect(screen.getByTestId("count-check")).toHaveTextContent("ETB 200 short");
  });

  it("lost bookings are counted the moment they are tapped, before any closing number", async () => {
    await ready();
    const strip = () => screen.getByTestId("loss-strip");
    expect(strip()).toHaveTextContent("Today0Yesterday0This week0");

    fireEvent.click(screen.getByRole("button", { name: "One more lost Wafid" }));
    fireEvent.click(screen.getByRole("button", { name: "One more lost Wafid" }));
    expect(screen.getByLabelText("Wafid lost")).toHaveValue("2");
    // Priced at the practice rate of 182: 2 × 10 USD = 20 USD = 3,640 birr.
    expect(screen.getByTestId("day-loss")).toHaveTextContent("Lost: 2 bookings · USD 20 · about ETB 3,640");
    expect(screen.getByTestId("day-result")).toHaveTextContent("No profit shown yet");

    // Losses alone are enough to save the day.
    fireEvent.click(screen.getByRole("button", { name: "Save (practice only)" }));
    await waitFor(() => expect(strip()).toHaveTextContent("Today2Yesterday0This week2"));
    expect(screen.getAllByText("2 lost · USD 20 · about ETB 3,640")).toHaveLength(2);

    // One was a mistake: take it back.
    fireEvent.click(screen.getByRole("button", { name: "One less lost Wafid" }));
    expect(screen.getByTestId("day-loss")).toHaveTextContent("Lost: 1 booking · USD 10 · about ETB 1,820");
  });

  it("a finished day explains the lost dollars and says the loss is inside the profit", async () => {
    await ready();
    // 20 sold and paid, 2 lost: 220 USD used, birr for 20 only.
    type("Dollars left (USD)", "780");
    type("Birr in hand (ETB)", "69000");
    type("Birr not collected yet (ETB)", "0");
    type("Wafid lost", "2");
    fireEvent.click(screen.getByText("How many bookings (optional)"));
    type("Wafid", "20");

    expect(screen.getByTestId("profit")).toHaveTextContent("1,040");
    const check = screen.getByTestId("count-check");
    expect(check).toHaveTextContent("Dollars: should use USD 220 (USD 20 of it lost)");
    expect(check).not.toHaveTextContent("more used");
    expect(screen.getByTestId("day-loss")).toHaveTextContent("already taken out of the profit above");
  });

  it("text that is not a number is flagged and blocks saving", async () => {
    await ready();
    type("Dollars left (USD)", "8oo");
    expect(screen.getByText("Not a number")).toBeInTheDocument();
    expect(screen.queryByTestId("profit")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save (practice only)" })).toBeDisabled();
  });

  it("a saved day appears under past days and in the week total", async () => {
    await ready();
    type("Dollars left (USD)", "800");
    type("Birr in hand (ETB)", "63150");
    type("Birr not collected yet (ETB)", "5850");
    fireEvent.click(screen.getByRole("button", { name: "Save (practice only)" }));

    await waitFor(() => expect(screen.getByRole("button", { name: "Save (practice only)" })).toBeEnabled());
    // Both tiles (this week, this month) now show the day's profit.
    await waitFor(() => expect(screen.getAllByText(/profit · 1 day/)).toHaveLength(2));
  });
});
