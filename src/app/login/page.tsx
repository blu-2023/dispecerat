"use client";

import { signIn } from "next-auth/react";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [otp, setOtp] = useState("");
  const [needOtp, setNeedOtp] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const router = useRouter();

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError("");

    const result = await signIn("credentials", {
      email,
      password,
      otp,
      redirect: false,
    });

    if (result?.error) {
      if (result.error === "OTP_REQUIRED") {
        setNeedOtp(true);
        setError("");
      } else if (result.error === "OTP_INVALID") {
        setNeedOtp(true);
        setError("Cod 2FA incorect");
      } else if (result.error === "LOCKED") {
        setError("Cont blocat temporar după prea multe încercări greșite. Încearcă peste 15 minute sau cere deblocarea unui administrator.");
      } else {
        setError("Email sau parolă incorectă");
      }
      setLoading(false);
    } else {
      router.push("/dashboard");
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-900">
      <Card className="w-full max-w-md">
        <CardHeader className="text-center">
          <div className="mx-auto mb-4 w-16 h-16 bg-blue-600 rounded-full flex items-center justify-center">
            <span className="text-white text-2xl font-bold">IG</span>
          </div>
          <CardTitle className="text-2xl">Dispecerat Interguard</CardTitle>
          <p className="text-sm text-muted-foreground mt-1">
            Sistem de monitorizare video și efracție
          </p>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="email@interguard.ro"
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="password">Parolă</Label>
              <Input
                id="password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </div>
            {needOtp && (
              <div className="space-y-2">
                <Label htmlFor="otp">Cod din aplicația de autentificare</Label>
                <Input
                  id="otp"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  autoFocus
                  maxLength={6}
                  value={otp}
                  onChange={(e) => setOtp(e.target.value)}
                  placeholder="123456"
                  className="font-mono tracking-widest"
                  required
                />
              </div>
            )}
            {error && (
              <p className="text-sm text-red-400 text-center">{error}</p>
            )}
            <Button type="submit" className="w-full" disabled={loading}>
              {loading ? "Se autentifică..." : "Autentificare"}
            </Button>
          </form>
          <p className="mt-4 text-center text-sm text-muted-foreground">
            Nu ai cont?{" "}
            <a href="/register" className="text-blue-400 hover:underline">
              Înregistrează-te
            </a>
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
