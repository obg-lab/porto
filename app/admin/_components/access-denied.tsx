import { PortalMark, SignOutButton } from "./shell";

export function AccessDenied() {
  return (
    <main className="denied">
      <PortalMark />
      <h1>Você não tem acesso à administração</h1>
      <p>Sua conta continua valendo nos aplicativos da comunidade. Para administrar, peça um papel administrativo a um proprietário.</p>
      <SignOutButton />
    </main>
  );
}
