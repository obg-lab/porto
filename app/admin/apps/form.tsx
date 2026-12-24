"use client";

import { Field, FieldDescription, FieldError, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { Textarea } from "@ui-sdk/react/textarea";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { AppDetail, UnlinkImpact } from "@/src/admin/apps";
import { receivedSentence } from "@/src/admin/apps-claims";
import { MinusIcon } from "../_components/icons";
import { Outcome, useAction, useFocusInvalid } from "../_components/outcome";
import { editApp, previewUnlink, registerApp } from "./actions";
import { Receives } from "./receives";
import { SecretPanel } from "./secret";

type Setup = {
  resources: { id: string; name: string }[];
  logoutUrls: { urls: string[]; omitted: boolean };
  mcpResource: string | null;
};

const scopeChoices = [
  { value: "profile", label: "Nome da pessoa" },
  { value: "email", label: "E-mail da pessoa" },
  { value: "entitlements", label: "Acesso aos recursos vinculados" },
];

const people = (count: number) => count === 1 ? "1 pessoa" : `${count} pessoas`;

function AllowedAddresses({ urls, omitted }: Setup["logoutUrls"]) {
  if (!urls.length && !omitted) {
    return <span>Nenhum endereço foi permitido ainda. Peça a quem opera a instalação para definir PORTO_OIDC_BACKCHANNEL_LOGOUT_URLS.</span>;
  }
  return (
    <span>
      {urls.length ? <>Permitidos por quem opera a instalação:{urls.map((url) => <code key={url} className="allowed">{url}</code>)}</> : null}
      {omitted ? " Há endereços permitidos que não são mostrados aqui: confirme com quem opera a instalação." : null}
      {" "}Outro endereço precisa entrar antes em PORTO_OIDC_BACKCHANNEL_LOGOUT_URLS.
    </span>
  );
}

/** Registers an application, or edits the one in `app`. */
export function AppForm({ app, resources, logoutUrls, mcpResource }: Setup & { app?: AppDetail }) {
  const save = useAction(app ? editApp : registerApp);
  const preview = useAction<UnlinkImpact>(previewUnlink);
  const [kind, setKind] = useState<"web" | "mcp">(app?.mcpResource ? "mcp" : "web");
  // `openid` is always there; the choices are the rest.
  const [scopes, setScopes] = useState<string[]>(app?.scopes.filter((scope) => scope !== "openid") ?? []);
  const [linked, setLinked] = useState<string[]>(app?.resources.map((resource) => resource.id) ?? []);
  // What the open review was computed for; a later change to the links closes it.
  const [reviewing, setReviewing] = useState<string>();
  const form = useRef<HTMLFormElement>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  useFocusInvalid(form, save.result);

  const errors: Record<string, string> = save.result?.status === "invalid" ? save.result.errors : {};
  const mcp = kind === "mcp";
  const removed = app?.resources.filter((resource) => !linked.includes(resource.id)) ?? [];
  const impact = reviewing === linked.join() && preview.result?.status === "ok" ? preview.result.data : undefined;
  const reviewOpen = reviewing === linked.join() && removed.length > 0;
  useEffect(() => { if (impact) reviewHeading.current?.focus(); }, [impact]);

  const created = !app && save.result?.status === "ok" ? save.result.data as { id: string; name: string; secret: string } : undefined;
  const [dismissed, setDismissed] = useState<{ id: string; name: string }>();

  if (created || dismissed) {
    const done = created ?? dismissed!;
    return (
      <>
        <p className="notice success" role="status">{done.name} foi registrado.</p>
        {created ? (
          <SecretPanel clientId={created.id} secret={created.secret}
            onDone={() => { setDismissed({ id: created.id, name: created.name }); save.reset(); }} />
        ) : <p>O segredo não está mais nesta página.</p>}
        <p className="row">
          <Link className="button primary" href={`/admin/apps/${done.id}`}>Abrir o aplicativo</Link>
          <Link className="button secondary" href="/admin/apps">Voltar para aplicativos</Link>
        </p>
      </>
    );
  }

  const values = () => {
    const data = new FormData(form.current!);
    const text = (name: string) => String(data.get(name) ?? "");
    return {
      name: text("name"), redirectUris: text("redirectUris"), postLogoutRedirectUris: text("postLogoutRedirectUris"),
      backchannelLogoutUri: text("backchannelLogoutUri"), allowedScopes: scopes, accessResourceIds: linked,
    };
  };
  const send = () => save.run(app ? { clientId: app.id, updatedAt: app.updatedAt, ...values() } : { kind, ...values() });
  const toggle = (list: string[], value: string, on: boolean) => on ? [...list, value] : list.filter((entry) => entry !== value);
  const linkedNames = resources.filter((resource) => linked.includes(resource.id)).map((resource) => resource.name);
  const sameItems = (a: string[], b: string[]) => a.length === b.length && a.every((item) => b.includes(item));
  const changesData = app && !mcp && !(sameItems(["openid", ...scopes], app.scopes)
    && sameItems(linked, app.resources.map((resource) => resource.id)));

  return (
    <form ref={form} className={app ? "form" : "card form"} noValidate onSubmit={(event) => {
      // Submitted by hand so that what was typed stays when the server rejects it.
      event.preventDefault();
      if (removed.length) {
        save.reset();
        setReviewing(linked.join());
        preview.run({ clientId: app!.id, accessResourceIds: linked });
      } else send();
    }}>
      {!app && mcpResource ? (
        <fieldset className="choices">
          <legend>Tipo de aplicativo</legend>
          <label className="choice">
            <input type="radio" name="kind" checked={!mcp} onChange={() => setKind("web")} />
            <span>Site ou aplicativo em que as pessoas entram</span>
          </label>
          <label className="choice">
            <input type="radio" name="kind" checked={mcp} onChange={() => setKind("mcp")} />
            <span>Servidor MCP</span>
          </label>
          {errors.kind ? <p data-slot="field-error">{errors.kind}</p> : null}
        </fieldset>
      ) : null}
      <Field name="name" className="field" invalid={errors.name ? true : undefined}>
        <FieldLabel>Nome</FieldLabel>
        <Input defaultValue={app?.name} maxLength={100} autoComplete="off" />
        <FieldError>{errors.name}</FieldError>
      </Field>
      <Field name="redirectUris" className="field" invalid={errors.redirectUris ? true : undefined}>
        <FieldLabel>Endereços de retorno</FieldLabel>
        <Textarea defaultValue={app?.redirectUris.join("\n")} rows={3} spellCheck={false} />
        <FieldDescription>Um por linha. O Porto só devolve a pessoa para um endereço escrito exatamente assim.</FieldDescription>
        <FieldError>{errors.redirectUris}</FieldError>
      </Field>
      <Field name="postLogoutRedirectUris" className="field" invalid={errors.postLogoutRedirectUris ? true : undefined}>
        <FieldLabel>Endereços de retorno depois de sair (opcional)</FieldLabel>
        <Textarea defaultValue={app?.postLogoutRedirectUris.join("\n")} rows={2} spellCheck={false} />
        <FieldDescription>Um por linha. Para onde a pessoa pode voltar quando sai a partir do aplicativo.</FieldDescription>
        <FieldError>{errors.postLogoutRedirectUris}</FieldError>
      </Field>
      <Field name="backchannelLogoutUri" className="field" invalid={errors.backchannelLogoutUri ? true : undefined}>
        <FieldLabel>Endereço que recebe o aviso de saída</FieldLabel>
        <Input type="url" defaultValue={app?.backchannelLogoutUri} autoComplete="off" spellCheck={false} />
        <FieldDescription><AllowedAddresses {...logoutUrls} /></FieldDescription>
        <FieldError>{errors.backchannelLogoutUri}</FieldError>
      </Field>

      {mcp ? (
        <>
          <dl className="fixed-values">
            <div><dt>Permissão</dt><dd><code>mcp:tools</code></dd></div>
            <div><dt>Recurso OAuth</dt><dd><code>{app?.mcpResource ?? mcpResource}</code></dd></div>
          </dl>
          <p className="hint">Os dois são fixos para um servidor MCP e não podem ser alterados.</p>
        </>
      ) : (
        <>
          <fieldset className="choices" aria-describedby={errors.allowedScopes ? "scopes-error" : undefined}>
            <legend>Dados que o aplicativo pode receber</legend>
            <label className="choice">
              <input type="checkbox" checked disabled readOnly />
              <span>Identificador da conta <small>Sempre enviado</small></span>
            </label>
            {scopeChoices.map((choice) => (
              <label key={choice.value} className="choice">
                <input type="checkbox" checked={scopes.includes(choice.value)} onChange={(event) => {
                  setScopes(toggle(scopes, choice.value, event.target.checked));
                  if (choice.value === "entitlements" && !event.target.checked) setLinked([]);
                }} />
                <span>{choice.label}</span>
              </label>
            ))}
            {errors.allowedScopes ? <p id="scopes-error" data-slot="field-error">{errors.allowedScopes}</p> : null}
          </fieldset>
          <fieldset className="choices" aria-describedby="resources-hint">
            <legend>Recursos vinculados</legend>
            <p className="hint" id="resources-hint">O aplicativo fica sabendo quem tem acesso a cada recurso marcado.</p>
            {resources.length ? resources.map((resource) => (
              <label key={resource.id} className="choice">
                <input type="checkbox" checked={linked.includes(resource.id)}
                  aria-invalid={errors.accessResourceIds ? true : undefined} onChange={(event) => {
                    setLinked(toggle(linked, resource.id, event.target.checked));
                    if (event.target.checked && !scopes.includes("entitlements")) setScopes([...scopes, "entitlements"]);
                  }} />
                <span>{resource.name}</span>
              </label>
            )) : <p className="muted">Nenhum recurso do tipo aplicativo foi criado ainda.</p>}
            {errors.accessResourceIds ? <p data-slot="field-error">{errors.accessResourceIds}</p> : null}
          </fieldset>
        </>
      )}

      {/* On an existing application the saved answer is above the form; this is what saving would change it to. */}
      {!app || changesData ? (
        <Receives headingLevel={app ? 3 : 2} mcpResource={mcp ? app?.mcpResource ?? mcpResource : null}
          sentence={receivedSentence(["openid", ...scopes], linkedNames)} scopes={["openid", ...scopes]} resources={linkedNames} />
      ) : null}

      {reviewOpen ? (
        <section className="review" aria-labelledby="unlink-title">
          <h3 id="unlink-title" ref={reviewHeading} tabIndex={-1}>Revisar impacto</h3>
          <p className="muted">Desvincular {removed.map((resource) => resource.name).join(", ")} de {app!.name}</p>
          <div role="status">
            {impact ? (
              impact.count ? (
                <div className="impact-side loss">
                  <h4><MinusIcon /> {people(impact.count)} {impact.count === 1 ? "perde" : "perdem"} acesso neste aplicativo</h4>
                  <ul>
                    {impact.people.map((person) => (
                      <li key={person.id}><strong>{person.name}</strong><span>{person.resources.join(", ")}</span></li>
                    ))}
                  </ul>
                  {impact.count > impact.people.length ? <p>E mais {people(impact.count - impact.people.length)}.</p> : null}
                </div>
              ) : <p className="impact-none">Ninguém que você pode ver perde essa informação com esta mudança.</p>
            ) : preview.pending || !preview.result ? <p>Calculando o impacto…</p> : null}
            {impact ? (
              <p>
                {impact.ownersHidden ? "Proprietários com esse acesso também são afetados, mas não aparecem para você. " : ""}
                Os grupos e as concessões não mudam. Sessões abertas no aplicativo podem levar até 60 minutos para terminar.
              </p>
            ) : null}
          </div>
          <Outcome result={preview.result} />
          <Outcome result={save.result} />
          <div className="actions">
            <button type="button" className="button secondary" onClick={() => {
              setReviewing(undefined);
              form.current?.querySelector<HTMLElement>("[type=submit]")?.focus();
            }}>Voltar</button>
            {impact ? (
              <button type="button" className="button primary" disabled={save.pending} onClick={send}>
                {save.pending ? "Salvando…" : impact.count
                  ? `Salvar e retirar de ${impact.count === 1 ? impact.people[0].name : people(impact.count)}`
                  : "Salvar alterações"}
              </button>
            ) : null}
          </div>
        </section>
      ) : <Outcome result={save.result} />}
      {app ? <p className="saved" role="status">{save.result?.status === "ok" ? "Alterações salvas." : ""}</p> : null}
      <div className="actions">
        {app ? null : <Link className="button secondary" href="/admin/apps">Cancelar</Link>}
        {reviewOpen ? null : <button type="submit" className="button primary" disabled={save.pending}>
          {app ? (removed.length ? "Revisar impacto" : save.pending ? "Salvando…" : "Salvar alterações")
            : save.pending ? "Registrando…" : "Registrar aplicativo"}
        </button>}
      </div>
    </form>
  );
}
