import { renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { useCarga } from "./useCarga";

describe("useCarga", () => {
  it("rejeição que não é aborto vira falha, em vez de carregar para sempre", async () => {
    const carregar = () => Promise.reject(new Error("erro de programação"));

    const { result } = renderHook(() => useCarga(carregar));

    await waitFor(() => expect(result.current).toEqual({ tipo: "falha" }));
  });
});
