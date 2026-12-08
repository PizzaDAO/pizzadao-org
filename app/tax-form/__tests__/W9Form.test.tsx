// Regression: picking a business classification used to emit two onChange calls from the same
// stale value (TIN auto-flip overwrote taxClassification -> backend 400).
import React, { useState } from "react";
import { describe, it, expect } from "vitest";
import { render, fireEvent, screen } from "@testing-library/react";
import { W9Form } from "../_components/W9Form";

function setup(initial: Record<string, any> = {}) {
  const latest: { current: Record<string, any> } = { current: initial };
  const Wrapper = () => {
    const [v, setV] = useState<Record<string, any>>(initial);
    return (
      <W9Form
        value={v as any}
        onChange={(n: any) => {
          latest.current = n;
          setV(n);
        }}
        onSwitchFormType={() => {}}
      />
    );
  };
  const { container } = render(<Wrapper />);
  const selects = () => Array.from(container.querySelectorAll("select")) as HTMLSelectElement[];
  return { latest, container, selects };
}

const CASES: Array<[string, string | null, string, "ssn" | "ein"]> = [
  ["individual", null, "individual", "ssn"],
  ["c_corp", null, "c_corp", "ein"],
  ["s_corp", null, "s_corp", "ein"],
  ["partnership", null, "partnership", "ein"],
  ["trust_estate", null, "trust_estate", "ein"],
  ["other", null, "other", "ein"],
  ["llc", "c", "llc_c", "ein"],
  ["llc", "s", "llc_s", "ein"],
  ["llc", "p", "llc_p", "ein"],
  ["llc", "disregarded", "individual", "ssn"],
];

describe("W9Form classification", () => {
  it.each(CASES)("%s / %s -> %s", (category, sub, expected, tin) => {
    const { latest, selects } = setup();
    fireEvent.change(selects()[0], { target: { value: category } });
    if (sub) fireEvent.change(selects()[1], { target: { value: sub } });
    expect(latest.current.taxClassification).toBe(expected);
    expect((document.querySelector(`input[name=w9-tin-type][value=${tin}]`) as HTMLInputElement).checked).toBe(true);
  });

  it("C corp selects EIN and clears SSN", () => {
    const { latest, selects } = setup({ ssn: "123-45-6789" });
    fireEvent.change(selects()[0], { target: { value: "c_corp" } });
    expect(latest.current.taxClassification).toBe("c_corp");
    expect(latest.current.ssn).toBe("");
    expect((document.querySelector("input[name=w9-tin-type][value=ein]") as HTMLInputElement).checked).toBe(true);
  });

  it("typed EIN survives C corp -> S corp", () => {
    const { latest, selects } = setup();
    fireEvent.change(selects()[0], { target: { value: "c_corp" } });
    fireEvent.change(screen.getByPlaceholderText("XX-XXXXXXX"), { target: { value: "12-3456789" } });
    fireEvent.change(selects()[0], { target: { value: "s_corp" } });
    expect(latest.current.taxClassification).toBe("s_corp");
    expect(latest.current.ein).toBe("12-3456789");
  });

  it("LLC disregarded yields individual with SSN", () => {
    const { latest, selects } = setup();
    fireEvent.change(selects()[0], { target: { value: "llc" } });
    fireEvent.change(selects()[1], { target: { value: "disregarded" } });
    expect(latest.current.taxClassification).toBe("individual");
    expect((document.querySelector("input[name=w9-tin-type][value=ssn]") as HTMLInputElement).checked).toBe(true);
  });
});
