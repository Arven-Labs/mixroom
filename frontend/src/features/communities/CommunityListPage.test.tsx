import { fireEvent, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { describe, expect, it } from "vitest";

import {
  URL_LISTA,
  UUID_ESCOLA,
  json,
  pagina,
  prepararFetchPreso,
  prepararRotas,
} from "../../test/comunidades";
import { UUID_COMUNIDADE } from "../../test/lobby";
import { CommunityListPage } from "./CommunityListPage";

const FALHA = "Não foi possível carregar as comunidades.";

describe("CommunityListPage", () => {
  it("lista as comunidades com link para cada uma", async () => {
    prepararRotas({ [URL_LISTA]: json(200, pagina()) });

    render(<CommunityListPage />);

    expect(screen.getByRole("heading", { name: "Minhas comunidades" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Carregando…");
    expect(await screen.findByRole("link", { name: "CS de sexta" })).toHaveAttribute(
      "href",
      `/communities/${UUID_COMUNIDADE}`,
    );
    expect(screen.getByRole("link", { name: "Escola" })).toHaveAttribute(
      "href",
      `/communities/${UUID_ESCOLA}`,
    );
    expect(screen.queryByText("Carregando…")).not.toBeInTheDocument();
  });

  it("sem comunidade mostra a frase de vazio", async () => {
    prepararRotas({ [URL_LISTA]: json(200, pagina([])) });

    render(<CommunityListPage />);

    expect(
      await screen.findByText("Você ainda não participa de nenhuma comunidade."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("listitem")).not.toBeInTheDocument();
  });

  it("sem sessão mostra a frase de sessão e nenhum botão", async () => {
    prepararRotas({ [URL_LISTA]: json(403, { code: "not_authenticated" }) });

    render(<CommunityListPage />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Sessão não ativa. Entre novamente.",
    );
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("falha mostra o botão, e tentar de novo refaz o pedido", async () => {
    let tentativas = 0;
    const fetchFalso = prepararRotas({
      [URL_LISTA]: () => {
        tentativas += 1;
        return tentativas <= 2
          ? json(500, { code: "internal_error" })()
          : json(200, pagina())();
      },
    });

    render(<CommunityListPage />);
    expect(await screen.findByRole("alert")).toHaveTextContent(FALHA);
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(FALHA);
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));

    expect(await screen.findByRole("link", { name: "Escola" })).toBeInTheDocument();
    expect(screen.queryByText(FALHA)).not.toBeInTheDocument();
    expect(fetchFalso).toHaveBeenCalledTimes(3);
  });

  it("desmontar com o pedido em voo aborta", () => {
    const { sinais } = prepararFetchPreso();

    const { unmount } = render(<CommunityListPage />);
    expect(sinais).toHaveLength(1);
    expect(sinais[0]?.aborted).toBe(false);
    unmount();

    expect(sinais[0]?.aborted).toBe(true);
  });

  it("no StrictMode o pedido abortado da primeira montagem não vira falha", async () => {
    const { sinais } = prepararFetchPreso();

    render(
      <StrictMode>
        <CommunityListPage />
      </StrictMode>,
    );
    await new Promise((resolver) => setTimeout(resolver, 20));

    expect(sinais.map((sinal) => sinal.aborted)).toEqual([true, false]);
    expect(screen.getByRole("status")).toHaveTextContent("Carregando…");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
