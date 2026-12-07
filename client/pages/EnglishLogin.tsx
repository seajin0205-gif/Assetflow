import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  createEnglishTradeClient,
  isTradeFailure,
} from "@/lib/english-trade-api";

const client = createEnglishTradeClient();

export default function EnglishLogin() {
  const navigate = useNavigate();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const previous = document.documentElement.lang;
    document.documentElement.lang = "en";
    return () => {
      document.documentElement.lang = previous;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void client.me().then((result) => {
      if (cancelled) return;
      if (result.ok) {
        navigate("/en/trade", { replace: true });
        return;
      }
      setChecking(false);
    });
    return () => {
      cancelled = true;
    };
  }, [navigate]);

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    const action =
      mode === "login"
        ? client.login(email, password)
        : client.register(email, password);
    void action.then((result) => {
      setSubmitting(false);
      if (isTradeFailure(result)) {
        setError(result.message);
        return;
      }
      navigate("/en/trade", { replace: true });
    });
  };

  return (
    <div className="dashboard-shell min-h-screen text-foreground">
      <header className="flex items-center justify-between px-6 py-4">
        <Link to="/" className="font-display text-base font-bold leading-6">
          Assetflow
        </Link>
        <ThemeToggle />
      </header>
      <main className="mx-auto flex w-full max-w-md flex-col px-6 py-16">
        <form
          className="glass-panel flex flex-col gap-6 p-8"
          onSubmit={onSubmit}
        >
          <div className="flex flex-col gap-2">
            <h1 className="font-display text-2xl font-bold leading-8">
              {mode === "login" ? "Sign in" : "Create an account"}
            </h1>
            <p className="text-sm leading-6 text-muted-foreground">
              {checking
                ? "Checking your session…"
                : "Paper trading for the English desk."}
            </p>
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="email">Email</Label>
            <Input
              id="email"
              name="email"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="password">Password</Label>
            <Input
              id="password"
              name="password"
              type="password"
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              value={password}
              minLength={8}
              onChange={(event) => setPassword(event.target.value)}
              required
            />
          </div>
          {error && (
            <p className="text-sm leading-6 text-destructive" role="alert">
              {error}
            </p>
          )}
          <Button type="submit" className="h-10" disabled={submitting || checking}>
            {submitting
              ? "Please wait…"
              : mode === "login"
                ? "Sign in"
                : "Create account"}
          </Button>
          <button
            type="button"
            className="h-8 text-sm font-medium leading-6 text-muted-foreground hover:text-foreground"
            onClick={() => {
              setMode((current) => (current === "login" ? "register" : "login"));
              setError(null);
            }}
          >
            {mode === "login"
              ? "Need an account? Create one"
              : "Already registered? Sign in"}
          </button>
        </form>
      </main>
    </div>
  );
}
