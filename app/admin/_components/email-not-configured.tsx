/** `variable` is the setting to fix (ADR 002). Its value is never read here. */
export function EmailNotConfigured({ variable, children }: { variable: string; children: React.ReactNode }) {
  return (
    <div className="notice warning">
      <p>O envio de e-mail não está configurado. Peça ao operador da instalação para configurar <code>{variable}</code>.</p>
      <p>{children}</p>
    </div>
  );
}
