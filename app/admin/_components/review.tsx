"use client";

// "Revisar impacto" (Spec 008). Every change that gives or removes access goes through this component.
import { useEffect, useRef } from "react";
import type { Affected, Impact } from "@/src/admin/impact";
import type { AccessChange, Review } from "@/src/admin/panel";
import { applyChange, previewChange } from "../actions";
import { CheckIcon, MinusIcon } from "./icons";
import { Outcome, useAction } from "./outcome";

const people = (count: number) => count === 1 ? "1 pessoa" : `${count} pessoas`;

function Side({ tone, title, affected }: { tone: "gain" | "loss"; title: string; affected: Affected }) {
  const more = affected.count - affected.people.length;
  return (
    <div className={`impact-side ${affected.count ? tone : "none"}`}>
      <h4>{tone === "gain" ? <CheckIcon /> : <MinusIcon />} {title}</h4>
      {affected.people.length ? (
        <ul>
          {affected.people.map((person) => (
            <li key={person.id}><strong>{person.name}</strong><span>{person.resources.join(", ")}</span></li>
          ))}
        </ul>
      ) : null}
      {more > 0 ? <p>E mais {people(more)}.</p> : null}
    </div>
  );
}

function Sides({ impact, done }: { impact: Impact; done?: boolean }) {
  const { gained, lost, otherAccounts } = impact;
  return (
    <>
      {gained.count || lost.count || otherAccounts ? (
        <div className="impact">
          <Side tone="gain" affected={gained}
            title={`${people(gained.count)} ${done ? (gained.count === 1 ? "ganhou" : "ganharam") : (gained.count === 1 ? "ganha" : "ganham")} acesso`} />
          <Side tone="loss" affected={lost}
            title={`${people(lost.count)} ${done ? (lost.count === 1 ? "perdeu" : "perderam") : (lost.count === 1 ? "perde" : "perdem")} acesso`} />
        </div>
      ) : <p className="impact-none">Ninguém ganha nem perde acesso com esta mudança.</p>}
      {otherAccounts ? (
        <p>{otherAccounts === 1 ? "Outra conta, que você não pode ver, também é afetada."
          : `Outras ${otherAccounts} contas, que você não pode ver, também são afetadas.`}</p>
      ) : null}
    </>
  );
}

export function ChangeReview({ change, title, onClose }: { change: AccessChange; title: string; onClose: (saved: boolean) => void }) {
  const preview = useAction<Review>(previewChange);
  const apply = useAction<Review>(applyChange);
  const heading = useRef<HTMLHeadingElement>(null);
  const saved = apply.result?.status === "ok" ? apply.result.data : undefined;
  const reviewed = preview.result?.status === "ok" ? preview.result.data : undefined;
  const { run } = preview;

  useEffect(() => {
    heading.current?.focus();
    run(change);
  }, [run, change]);
  useEffect(() => { if (saved) heading.current?.focus(); }, [saved]);

  const differs = saved && reviewed
    && JSON.stringify([saved.impact.gained, saved.impact.lost]) !== JSON.stringify([reviewed.impact.gained, reviewed.impact.lost]);

  return (
    <section className="review" aria-labelledby="review-title">
      <h3 id="review-title" ref={heading} tabIndex={-1}>{saved ? "Mudança salva" : "Revisar impacto"}</h3>
      <p className="muted">{title}</p>
      <div role="status">
        {saved ? (
          <>
            {differs ? <p>Os dados mudaram depois da revisão. Este é o resultado do que foi salvo.</p> : null}
            <Sides impact={saved.impact} done />
            {saved.impact.lost.count || (saved.impact.otherAccounts && saved.kind !== "grant" && saved.kind !== "join")
              ? <p>Sessões abertas no aplicativo podem levar até 60 minutos para terminar.</p> : null}
          </>
        ) : reviewed ? <Sides impact={reviewed.impact} />
          : preview.pending || !preview.result ? <p>Calculando o impacto…</p> : null}
      </div>
      <Outcome result={preview.result} />
      <Outcome result={apply.result} />
      <div className="actions">
        <button type="button" className="button secondary" onClick={() => onClose(Boolean(saved))} disabled={apply.pending}>
          {saved ? "Fechar" : "Voltar"}
        </button>
        {reviewed && !saved && apply.result?.status !== "conflict" ? (
          <button type="button" className="button primary" disabled={apply.pending} onClick={() => apply.run(change)}>
            {apply.pending ? "Salvando…" : reviewed.label}
          </button>
        ) : null}
      </div>
    </section>
  );
}
