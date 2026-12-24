import Link from "next/link";
import "./admin/admin.css";

// Members reach Porto from the application they want to use. "Minha conta" (Spec 005) is all there is here.
export default function Home() {
  return (
    <main className="admin denied empty">
      <h1>Porto</h1>
      <p>Uma conta para acessar os espaços da sua comunidade.</p>
      <p>Para entrar, abra o aplicativo que você quer usar. O Porto pede seu e-mail e sua senha quando precisar.</p>
      <Link className="button secondary" href="/account">Minha conta</Link>
      <Link className="button secondary" href="/admin">Administrar a comunidade</Link>
    </main>
  );
}
