// "O que este aplicativo recebe" (Spec 008). No state: the form and the detail page both render it.
import { receivedClaims } from "@/src/admin/apps-claims";

export function Receives({ sentence, scopes, resources, mcpResource, headingLevel }: {
  sentence: string; scopes: string[]; resources: string[]; mcpResource?: string | null; headingLevel: 2 | 3;
}) {
  const Heading = `h${headingLevel}` as const;
  return (
    <section className="receives" aria-labelledby="receives-title">
      <Heading id="receives-title">O que este aplicativo recebe</Heading>
      {mcpResource ? (
        <>
          <p>Este servidor recebe um token de acesso com: identificador da conta (<code>sub</code>), identificador do aplicativo (<code>client_id</code>) e a permissão <code>mcp:tools</code>. Nem nome nem e-mail.</p>
          <p>O Porto só emite o token para quem tem acesso ao recurso de API <code>{mcpResource}</code>. Um token já emitido vale por até 5 minutos.</p>
        </>
      ) : (
        <>
          <p>{sentence}</p>
          <ul>
            {receivedClaims(scopes, resources).map((entry) => (
              <li key={entry.claims[0]}>
                <span>{entry.label.charAt(0).toUpperCase() + entry.label.slice(1)}</span>
                <span>{entry.claims.map((claim) => <code key={claim}>{claim}</code>)}</span>
              </li>
            ))}
          </ul>
          <p className="hint">Cada dado só vai se o aplicativo pedir na entrada. Junto vão os dados técnicos do OpenID Connect, como emissor e validade.</p>
          <p><strong>Quem decide se abre o conteúdo é o aplicativo.</strong> O Porto não tem como bloquear conteúdo em um aplicativo que ignore essa informação.</p>
        </>
      )}
    </section>
  );
}
