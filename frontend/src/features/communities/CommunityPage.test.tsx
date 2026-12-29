import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  URL_DETALHE,
  URL_LOBBIES,
  URL_PARTIDAS,
  detalhe,
  json,
  prepararFetchPreso,
  prepararRotas,
} from "../../test/comunidades";
import { MEMBRO_1, MEMBRO_3, UUID_COMUNIDADE, UUID_LOBBY, lobby } from "../../test/lobby";
import { CommunityPage } from "./CommunityPage";

function abrir() {
  return render(<CommunityPage communityId={UUID_COMUNIDADE} />);
}

function linhas() {
  return screen.getAllByRole("listitem").map((linha) => ({
    nome: within(linha).getByText(/^Membro \d+$/).textContent,
    responsavel: within(linha).queryByText("Responsável") !== null,
    voce: within(linha).queryByText("Você") !== null,
  }));
}

describe("CommunityPage", () => {
  it("mostra nome, membros numerados e as marcas de quem é quem", async () => {
    prepararRotas({ [URL_DETALHE]: json(200, detalhe()), [URL_LOBBIES]: json(200, []) });

    abrir();

    expect(await screen.findByRole("heading", { name: "CS de sexta" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Membros" })).toBeInTheDocument();
    expect(linhas()).toEqual([
      { nome: "Membro 1", responsavel: true, voce: false },
      { nome: "Membro 2", responsavel: false, voce: true },
      { nome: "Membro 3", responsavel: false, voce: false },
    ]);
    expect(screen.getByRole("link", { name: "Minhas comunidades" })).toHaveAttribute("href", "/");
  });

  it("quem é responsável e está olhando recebe as duas marcas, em qualquer posição", async () => {
    const members = [
      { member_id: MEMBRO_3, role: "member", joined_at: "2026-12-01T00:00:00Z" },
      { member_id: MEMBRO_1, role: "owner", joined_at: "2026-12-02T00:00:00Z" },
    ];
    prepararRotas({
      [URL_DETALHE]: json(200, detalhe({ members })),
      [URL_LOBBIES]: json(200, []),
      // Quem olha é a responsável: a página pede os convites dela.
      [`/api/communities/${UUID_COMUNIDADE}/invites/`]: json(200, []),
    });

    abrir();

    await screen.findByRole("heading", { name: "CS de sexta" });
    expect(linhas()).toEqual([
      { nome: "Membro 1", responsavel: false, voce: false },
      { nome: "Membro 2", responsavel: true, voce: true },
    ]);
  });

  it("com lobby aberto mostra o link para ele", async () => {
    prepararRotas({ [URL_DETALHE]: json(200, detalhe()), [URL_LOBBIES]: json(200, [lobby()]) });

    abrir();

    expect(await screen.findByRole("link", { name: "Ver lobby aberto" })).toHaveAttribute(
      "href",
      `/lobbies/${UUID_LOBBY}`,
    );
    expect(screen.queryByText("Nenhum lobby aberto no momento.")).not.toBeInTheDocument();
  });

  it("sem lobby mostra a frase e nenhum link de lobby", async () => {
    prepararRotas({ [URL_DETALHE]: json(200, detalhe()), [URL_LOBBIES]: json(200, []) });

    abrir();

    expect(await screen.findByText("Nenhum lobby aberto no momento.")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Ver lobby aberto" })).not.toBeInTheDocument();
  });

  it.each([
    [404, "not_found", "Comunidade não encontrada ou você não é membro."],
    [403, "not_authenticated", "Sessão não ativa. Entre novamente."],
  ])("%i mostra a frase certa, o link de volta e nenhum botão", async (status, code, frase) => {
    prepararRotas({
      [URL_DETALHE]: json(status, { code }),
      [URL_LOBBIES]: json(status, { code }),
    });

    abrir();

    expect(await screen.findByRole("alert")).toHaveTextContent(frase);
    expect(screen.getByRole("link", { name: "Minhas comunidades" })).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("falha mostra o botão, e tentar de novo refaz os dois pedidos", async () => {
    let tentativas = 0;
    const fetchFalso = prepararRotas({
      [URL_DETALHE]: () => {
        tentativas += 1;
        return tentativas <= 2 ? json(500, {})() : json(200, detalhe())();
      },
      [URL_LOBBIES]: json(200, []),
    });
    const falha = "Não foi possível carregar a comunidade.";

    abrir();
    expect(await screen.findByRole("alert")).toHaveTextContent(falha);
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(falha);
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));

    expect(await screen.findByRole("heading", { name: "CS de sexta" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(fetchFalso.mock.calls.filter(([url]) => url !== URL_PARTIDAS)).toHaveLength(6);
  });

  it("desmontar com os pedidos em voo aborta os dois", () => {
    const { sinais } = prepararFetchPreso();

    const { unmount } = abrir();
    expect(screen.getByRole("status")).toHaveTextContent("Carregando…");
    expect(sinais.map((sinal) => sinal.aborted)).toEqual([false, false]);
    unmount();

    expect(sinais.map((sinal) => sinal.aborted)).toEqual([true, true]);
  });
});
