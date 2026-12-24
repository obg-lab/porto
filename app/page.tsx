import Link from "next/link";
import "./admin/admin.css";

// Members reach Porto from the application they want to use: there is no member area yet (Spec 005).
export default function Home() {
  return (
    <main className="admin denied empty">
      <h1>Porto</h1>
      <p>Uma conta para acessar os espaços da sua comunidade.</p>
      <p>Para entrar, abra o aplicativo que você quer usar. O Porto pede seu e-mail e sua senha quando precisar.</p>
      <Link className="button secondary" href="/admin">Administrar a comunidade</Link>
    </main>
  );
}
