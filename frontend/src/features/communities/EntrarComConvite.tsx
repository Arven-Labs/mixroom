export function EntrarComConvite() {
  return (
    <form className="formulario">
      <label className="formulario__rotulo" htmlFor="codigo-para-entrar">
        Código do convite
      </label>
      <input id="codigo-para-entrar" className="formulario__campo" type="text" />
      <button type="button" className="botao">
        Entrar com convite
      </button>
    </form>
  );
}
