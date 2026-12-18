"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

type Policy = {
  require2fa: boolean;
  sessionHours: number;
  retentionDays: number;
  plateRetentionDays: number;
  accessRetentionDays: number;
  auditRetentionDays: number;
};
type Limits = Record<string, { min: number; max: number }>;
type Chain = { ok: boolean; checked: number; legacy: number; firstBad?: { createdAt: string; action: string; reason: string } };
type Counts = Record<string, number>;

const FIELDS: { key: keyof Policy; label: string; hint: string; unit: string }[] = [
  { key: "retentionDays", label: "Alerte AI, imagini și clipuri", hint: "și intervențiile echipajelor închise", unit: "zile" },
  { key: "plateRetentionDays", label: "Numere auto citite", hint: "date personale, păstrare scurtă", unit: "zile" },
  { key: "accessRetentionDays", label: "Evenimente control acces", hint: "cartele, uși", unit: "zile" },
  { key: "auditRetentionDays", label: "Jurnal de audit și istoric camere", hint: "minimum 180 de zile (NIS2)", unit: "zile" },
  { key: "sessionHours", label: "Deconectare automată după", hint: "o tură + rezervă", unit: "ore" },
];

const COUNT_LABELS: Record<string, string> = {
  detections: "alerte", plateReads: "numere auto", accessEvents: "evenimente acces",
  dispatches: "intervenții", healthEvents: "istoric camere", auditLogs: "intrări audit", files: "fișiere",
};

export default function SecurityClient({
  isAdmin, totpEnabled, policy: initial, limits, users2fa, usersTotal,
}: {
  isAdmin: boolean; totpEnabled: boolean; policy: Policy; limits: Limits; users2fa: number; usersTotal: number;
}) {
  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <h1 className="text-2xl font-bold">Securitate și date personale</h1>
      <TwoFactor enabled={totpEnabled} required={initial.require2fa} />
      {isAdmin && <PolicyCard initial={initial} limits={limits} users2fa={users2fa} usersTotal={usersTotal} />}
      <AuditCard />
      {isAdmin && <RetentionCard />}
      <GdprCard policy={initial} />
    </div>
  );
}

function TwoFactor({ enabled, required }: { enabled: boolean; required: boolean }) {
  const router = useRouter();
  const { update } = useSession();
  const [setup, setSetup] = useState<{ qr: string; secret: string } | null>(null);
  const [code, setCode] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function start() {
    setBusy(true); setMsg(null);
    const r = await fetch("/api/account/2fa", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ step: "setup" }),
    });
    const d = await r.json();
    setBusy(false);
    if (!r.ok) { setMsg({ ok: false, text: d.error || "Eroare" }); return; }
    setSetup({ qr: d.qr, secret: d.secret });
  }

  async function confirmCode() {
    setBusy(true); setMsg(null);
    const r = await fetch("/api/account/2fa", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ step: "enable", code }),
    });
    const d = await r.json();
    setBusy(false);
    if (!r.ok) { setMsg({ ok: false, text: d.error || "Eroare" }); return; }
    setSetup(null); setCode("");
    setMsg({ ok: true, text: "2FA activ. De acum, la autentificare îți cerem și codul din aplicație." });
    await update();
    router.refresh();
  }

  async function disable() {
    const c = prompt("Codul de 6 cifre din aplicație, pentru a dezactiva 2FA:");
    if (!c) return;
    const r = await fetch("/api/account/2fa", {
      method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: c }),
    });
    const d = await r.json();
    if (!r.ok) { setMsg({ ok: false, text: d.error || "Eroare" }); return; }
    await update();
    router.refresh();
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2">
          Autentificare în doi pași (contul meu)
          <Badge className={enabled ? "bg-green-900/30 text-green-400" : "bg-slate-700 text-slate-300"}>
            {enabled ? "Activă" : "Inactivă"}
          </Badge>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {!enabled && required && (
          <p className="rounded border border-amber-700 bg-amber-900/20 p-2 text-amber-300">
            Organizația cere 2FA. Până îl activezi, contul poate doar să vadă, nu și să modifice.
          </p>
        )}
        <p className="text-muted-foreground">
          La autentificare se cere, pe lângă parolă, un cod de 6 cifre din Google Authenticator,
          Microsoft Authenticator sau altă aplicație compatibilă. După 5 încercări greșite contul se blochează 15 minute.
        </p>
        {!enabled && !setup && <Button onClick={start} disabled={busy}>Configurează 2FA</Button>}
        {setup && (
          <div className="flex flex-wrap gap-4 items-start">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={setup.qr} alt="Cod QR pentru aplicația de autentificare" className="rounded bg-white p-1 w-44 h-44" />
            <div className="space-y-2 flex-1 min-w-56">
              <p>1. Scanează codul QR cu aplicația de pe telefon.</p>
              <p className="text-muted-foreground">
                Sau introdu manual cheia: <span className="font-mono text-xs break-all text-slate-200">{setup.secret}</span>
              </p>
              <p>2. Scrie codul de 6 cifre afișat:</p>
              <div className="flex gap-2">
                <Input value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" maxLength={6}
                  placeholder="123456" className="w-32 font-mono" />
                <Button onClick={confirmCode} disabled={busy || code.length !== 6}>Activează</Button>
              </div>
            </div>
          </div>
        )}
        {enabled && !required && <Button variant="outline" onClick={disable}>Dezactivează 2FA</Button>}
        {msg && <p className={msg.ok ? "text-green-400" : "text-red-400"}>{msg.text}</p>}
      </CardContent>
    </Card>
  );
}

function PolicyCard({ initial, limits, users2fa, usersTotal }: { initial: Policy; limits: Limits; users2fa: number; usersTotal: number }) {
  const router = useRouter();
  const [p, setP] = useState(initial);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function save() {
    setMsg(null);
    const r = await fetch("/api/security/policy", {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(p),
    });
    const d = await r.json();
    if (!r.ok) { setMsg({ ok: false, text: d.error || "Eroare" }); return; }
    setP(d.policy);
    setMsg({ ok: true, text: "Salvat." });
    router.refresh();
  }

  return (
    <Card>
      <CardHeader><CardTitle className="text-base">Politica organizației</CardTitle></CardHeader>
      <CardContent className="space-y-4 text-sm">
        <label className="flex items-start gap-2">
          <input type="checkbox" className="mt-1" checked={p.require2fa}
            onChange={(e) => setP({ ...p, require2fa: e.target.checked })} />
          <span>
            2FA obligatoriu pentru toți utilizatorii
            <span className="block text-muted-foreground">Acum: {users2fa} din {usersTotal} conturi active au 2FA.</span>
          </span>
        </label>
        <div className="grid sm:grid-cols-2 gap-3">
          {FIELDS.map((f) => (
            <div key={f.key} className="space-y-1">
              <Label htmlFor={f.key}>{f.label}</Label>
              <div className="flex items-center gap-2">
                <Input id={f.key} type="number" className="w-28" min={limits[f.key]?.min} max={limits[f.key]?.max}
                  value={p[f.key] as number}
                  onChange={(e) => setP({ ...p, [f.key]: Number(e.target.value) })} />
                <span className="text-muted-foreground">{f.unit}</span>
              </div>
              <p className="text-xs text-muted-foreground">{f.hint}</p>
            </div>
          ))}
        </div>
        <div className="flex items-center gap-3">
          <Button onClick={save}>Salvează</Button>
          {msg && <span className={msg.ok ? "text-green-400" : "text-red-400"}>{msg.text}</span>}
        </div>
      </CardContent>
    </Card>
  );
}

function AuditCard() {
  const [res, setRes] = useState<Chain | null>(null);
  const [busy, setBusy] = useState(false);
  async function verify() {
    setBusy(true);
    const r = await fetch("/api/audit/verify");
    setRes(await r.json());
    setBusy(false);
  }
  return (
    <Card>
      <CardHeader><CardTitle className="text-base">Integritatea jurnalului de audit</CardTitle></CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">
          Fiecare intrare din jurnal (autentificări, decizii pe alerte, modificări de setări) poartă o amprentă
          care o leagă de intrarea anterioară. O intrare modificată sau ștearsă din mijloc rupe lanțul.
        </p>
        <div className="flex items-center gap-3">
          <Button variant="outline" onClick={verify} disabled={busy}>{busy ? "Se verifică..." : "Verifică acum"}</Button>
          <a href="/api/audit/export" className="text-blue-400 hover:underline">Descarcă jurnalul (CSV)</a>
        </div>
        {res && (res.ok ? (
          <p className="text-green-400">Lanț intact: {res.checked} intrări verificate
            {res.legacy > 0 && <span className="text-muted-foreground"> ({res.legacy} intrări mai vechi, fără amprentă)</span>}.</p>
        ) : (
          <p className="text-red-400">
            Lanț rupt la intrarea „{res.firstBad?.action}” din {res.firstBad && new Date(res.firstBad.createdAt).toLocaleString("ro-RO")}:
            {" "}{res.firstBad?.reason}.
          </p>
        ))}
      </CardContent>
    </Card>
  );
}

function RetentionCard() {
  const [res, setRes] = useState<Counts | null>(null);
  const [err, setErr] = useState("");
  async function run() {
    if (!confirm("Șterg acum datele mai vechi decât perioadele de păstrare setate? Operația nu poate fi anulată.")) return;
    setErr("");
    const r = await fetch("/api/maintenance/retention", { method: "POST" });
    const d = await r.json();
    if (!r.ok) { setErr(d.error || "Eroare"); return; }
    setRes(d);
  }
  return (
    <Card>
      <CardHeader><CardTitle className="text-base">Ștergere automată</CardTitle></CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">
          Serverul AI rulează ștergerea o dată pe zi. O poți porni și manual.
        </p>
        <Button variant="outline" onClick={run}>Rulează acum</Button>
        {err && <p className="text-red-400">{err}</p>}
        {res && (
          <p>
            Șterse: {Object.entries(res).filter(([, v]) => v > 0).map(([k, v]) => `${v} ${COUNT_LABELS[k] ?? k}`).join(", ") || "nimic de șters"}.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function GdprCard({ policy }: { policy: Policy }) {
  return (
    <Card>
      <CardHeader><CardTitle className="text-base">GDPR și NIS2 pe scurt</CardTitle></CardHeader>
      <CardContent className="text-sm space-y-2 text-muted-foreground">
        <p><span className="text-slate-200">Ce date personale prelucrează dispeceratul:</span> imagini și clipuri de la camere,
          numere de înmatriculare, evenimente de control acces, poziția GPS a echipajelor în timpul turei,
          datele utilizatorilor și jurnalul lor de activitate.</p>
        <p><span className="text-slate-200">Cât le păstrează:</span> alerte și clipuri {policy.retentionDays} zile,
          numere auto {policy.plateRetentionDays} zile, control acces {policy.accessRetentionDays} zile,
          jurnal de audit {policy.auditRetentionDays} zile. După aceea se șterg automat.</p>
        <p><span className="text-slate-200">Cine are acces:</span> doar conturile organizației, cu roluri.
          Rolul „Observator” vede, dar nu poate modifica nimic (potrivit pentru ENGIE sau auditori).</p>
        <p><span className="text-slate-200">Trasabilitate (NIS2):</span> fiecare autentificare, decizie pe alertă,
          intervenție și modificare de setări rămâne în jurnalul de audit, cu IP și amprentă verificabilă.</p>
        <p>Camerele trebuie semnalizate la fața locului, iar evaluarea de impact (DPIA) și registrul de prelucrări
          rămân în sarcina operatorului.</p>
      </CardContent>
    </Card>
  );
}
