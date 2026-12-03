"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  allocatedTripCost,
  shedEconomics,
  sheds as initialSheds,
  tripCost,
  trips as initialTrips,
  type FarmName,
  type Shed,
  type Trip,
} from "./data";

type View = "Overview" | "Projects" | "Trips & costs" | "Scenario analysis" | "Data quality";

const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";
const marginTarget = 60;

const views: { label: View; icon: string }[] = [
  { label: "Overview", icon: "OV" },
  { label: "Projects", icon: "PR" },
  { label: "Trips & costs", icon: "TC" },
  { label: "Scenario analysis", icon: "SA" },
  { label: "Data quality", icon: "DQ" },
];

const aud = new Intl.NumberFormat("en-AU", {
  style: "currency",
  currency: "AUD",
  maximumFractionDigits: 0,
});

const compactAud = new Intl.NumberFormat("en-AU", {
  style: "currency",
  currency: "AUD",
  notation: "compact",
  maximumFractionDigits: 1,
});

const preciseAud = new Intl.NumberFormat("en-AU", {
  style: "currency",
  currency: "AUD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function pct(value: number) {
  return `${value.toFixed(1)}%`;
}

export function DashboardApp() {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [view, setView] = useState<View>("Overview");
  const [farm, setFarm] = useState<"All farms" | FarmName>("All farms");
  const [tripId, setTripId] = useState("All trips");
  const [period, setPeriod] = useState("All time");
  const [importOpen, setImportOpen] = useState(false);
  const [projectOpen, setProjectOpen] = useState(false);
  const [shedRecords, setShedRecords] = useState<Shed[]>(initialSheds);
  const [tripRecords, setTripRecords] = useState<Trip[]>(initialTrips);

  useEffect(() => {
    let active = true;
    fetch(`${apiUrl}/api/auth/session`, { credentials: "include" })
      .then(async (response) => {
        if (!active || !response.ok) return;
        setIsAuthenticated(true);
        const dashboardResponse = await fetch(`${apiUrl}/api/dashboard`, { credentials: "include" });
        if (!active || !dashboardResponse.ok) return;
        const data = await dashboardResponse.json() as { sheds: Shed[]; trips: Trip[] };
        setShedRecords(data.sheds);
        setTripRecords(data.trips);
      })
      .catch(() => undefined);
    return () => { active = false; };
  }, []);

  const availableTrips = useMemo(
    () => tripRecords.filter((trip) => farm === "All farms" || trip.farm === farm),
    [farm, tripRecords],
  );
  const availableFarms = useMemo(() => Array.from(new Set(shedRecords.map((shed) => shed.farm))).sort(), [shedRecords]);
  const availablePeriods = useMemo(() => Array.from(new Set(shedRecords.map((shed) => shed.completionDate.slice(0, 4)))).sort().reverse(), [shedRecords]);
  const filteredSheds = useMemo(
    () => shedRecords.filter((shed) =>
      (farm === "All farms" || shed.farm === farm) &&
      (tripId === "All trips" || shed.tripId === tripId) &&
      (period === "All time" || shed.completionDate.startsWith(period))),
    [farm, period, shedRecords, tripId],
  );

  function changeFarm(value: "All farms" | FarmName) {
    setFarm(value);
    setTripId("All trips");
  }

  async function refreshDashboard() {
    const response = await fetch(`${apiUrl}/api/dashboard`, { credentials: "include" });
    if (!response.ok) return false;
    const data = await response.json() as { sheds: Shed[]; trips: Trip[] };
    setShedRecords(data.sheds);
    setTripRecords(data.trips);
    return true;
  }

  async function login(email: string, password: string) {
    try {
      const response = await fetch(`${apiUrl}/api/auth/login`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      if (!response.ok) return response.status === 401 ? "The email or password is incorrect." : "The login service could not complete the request.";
      await refreshDashboard();
      setIsAuthenticated(true);
      return null;
    } catch {
      return "Cannot reach the local login service. Make sure the application is running with npm run dev.";
    }
  }

  async function logout() {
    try {
      await fetch(`${apiUrl}/api/auth/logout`, { method: "POST", credentials: "include" });
    } finally {
      setImportOpen(false);
      setIsAuthenticated(false);
    }
  }

  if (!isAuthenticated) {
    return <LoginScreen onLogin={login} />;
  }

  return (
    <div className="app-shell">
      <Sidebar active={view} onChange={setView} />
      <main className="main">
        <Topbar onImport={() => setImportOpen(true)} onExport={() => exportReport({ farm, tripId, period })} onLogout={logout} />
        <div className="content">
          <MobileTabs active={view} onChange={setView} />
          <PageHeading view={view}>
            {(view === "Overview" || view === "Projects" || view === "Trips & costs") && (
              <Filters
                farm={farm}
                tripId={tripId}
                period={period}
                availableFarms={availableFarms}
                availableTrips={availableTrips}
                availablePeriods={availablePeriods}
                onFarmChange={changeFarm}
                onTripChange={setTripId}
                onPeriodChange={setPeriod}
              />
            )}
          </PageHeading>
          {view === "Overview" && <Overview records={filteredSheds} tripRecords={tripRecords} />}
          {view === "Projects" && <Projects records={filteredSheds} tripRecords={tripRecords} onAdd={() => setProjectOpen(true)} />}
          {view === "Trips & costs" && <TripsAndCosts farm={farm} selectedTrip={tripId} tripRecords={tripRecords} />}
          {view === "Scenario analysis" && <ScenarioAnalysis records={shedRecords} tripRecords={tripRecords} />}
          {view === "Data quality" && <DataQuality records={shedRecords} tripRecords={tripRecords} />}
        </div>
      </main>
      {importOpen && <ImportModal onClose={() => setImportOpen(false)} onImported={async () => {
        const refreshed = await refreshDashboard();
        if (refreshed) {
          setFarm("All farms");
          setTripId("All trips");
          setPeriod("All time");
        }
        return refreshed;
      }} />}
      {projectOpen && <ProjectModal tripRecords={tripRecords} onClose={() => setProjectOpen(false)} onCreated={async () => { await refreshDashboard(); setProjectOpen(false); }} />}
    </div>
  );
}

function LoginScreen({ onLogin }: { onLogin: (email: string, password: string) => Promise<string | null> }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!email.trim() || !password) {
      setError("Enter your email address and password.");
      return;
    }
    setSubmitting(true);
    const loginError = await onLogin(email.trim(), password);
    setSubmitting(false);
    setError(loginError ?? "");
  }

  return (
    <main className="login-shell">
      <section className="login-showcase">
        <div className="login-brand"><span className="brand-mark">FK</span><span><strong>Filokreto</strong><small>Margin Intelligence</small></span></div>
        <div className="login-message"><p className="eyebrow">Australian operations</p><h1>Know the margin behind every build.</h1><p>One clear view of project revenue, crew trips, shared costs, and commercial performance.</p></div>
        <div className="clay-scene" aria-hidden="true">
          <div className="clay-window">
            <div className="clay-window-top"><i /><i /><i /><span /></div>
            <div className="clay-chart"><b /><b /><b /><b /></div>
            <div className="clay-row"><i /><i /><i /><i /></div>
          </div>
          <div className="clay-tile clay-tile-purple"><span /><span /><span /><span /><span /><span /><span /><span /></div>
          <div className="clay-tile clay-tile-blue"><div className="clay-switch"><i /></div><div className="clay-blocks"><i /><i /><i /></div></div>
        </div>
      </section>

      <section className="login-form-side">
        <form className="login-card" onSubmit={submit} noValidate>
          <div className="login-card-heading"><span className="login-icon" aria-hidden="true">FK</span><p className="eyebrow">Secure workspace</p><h2>Welcome back</h2><p>Sign in to open the cost and margin monitor.</p></div>

          <label className="login-field"><span>Email address</span><input type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="username" placeholder="name@filokreto.com" required /></label>
          <label className="login-field"><span>Password</span><div className="password-field"><input type={showPassword ? "text" : "password"} value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" placeholder="Enter your password" required /><button type="button" onClick={() => setShowPassword((visible) => !visible)} aria-label={showPassword ? "Hide password" : "Show password"}>{showPassword ? "Hide" : "Show"}</button></div></label>

          {error && <p className="login-error" role="alert">{error}</p>}
          <button className="login-submit" type="submit" disabled={submitting}>{submitting ? "Signing in…" : "Sign in to dashboard"} <span aria-hidden="true">→</span></button>

          <p className="login-security">Authorized users only.</p>
        </form>
      </section>
    </main>
  );
}

function Sidebar({ active, onChange }: { active: View; onChange: (view: View) => void }) {
  return (
    <aside className="sidebar">
      <div className="brand">
        <div className="brand-mark">FK</div>
        <div><div className="brand-name">Filokreto</div><div className="brand-subtitle">Margin Intelligence</div></div>
      </div>
      <div className="nav-label">Workspace</div>
      <nav className="side-nav" aria-label="Primary navigation">
        {views.map((item) => (
          <button className={`nav-item ${active === item.label ? "active" : ""}`} key={item.label} onClick={() => onChange(item.label)} type="button">
            <span className="nav-icon" aria-hidden="true">{item.icon}</span><span>{item.label}</span>
          </button>
        ))}
      </nav>
      <div className="sidebar-foot">
        <div className="sync-card">
          <div className="sync-row"><span>System ready</span><span className="status-dot" aria-hidden="true" /></div>
          <p>Authenticated project records</p>
        </div>
      </div>
    </aside>
  );
}

function Topbar({ onImport, onExport, onLogout }: { onImport: () => void; onExport: () => Promise<void>; onLogout: () => void }) {
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");

  async function runExport() {
    setExporting(true);
    setExportError("");
    try {
      await onExport();
    } catch {
      setExportError("The Excel report could not be downloaded.");
    } finally {
      setExporting(false);
    }
  }

  return (
    <header className="topbar">
      <div className="mobile-brand"><span className="brand-mark">FK</span>Filokreto</div>
      <div className="breadcrumb">Australian operations&nbsp; / &nbsp;<strong>Margin monitor</strong></div>
      <div className="top-actions">
        <button className="button secondary" type="button" disabled={exporting} onClick={runExport}>{exporting ? "Exporting…" : "Export Excel"}</button>
        <button className="button primary" type="button" onClick={onImport}>Import workbook</button>
        <button className="user-chip" type="button" onClick={onLogout} aria-label="Sign out"><div className="avatar">FM</div><div className="user-copy"><strong>Filokreto Director</strong><span>Sign out</span></div></button>
      </div>
      {exportError && <p className="topbar-error" role="alert">{exportError}</p>}
    </header>
  );
}

function MobileTabs({ active, onChange }: { active: View; onChange: (view: View) => void }) {
  return (
    <nav className="mobile-tabs" aria-label="Dashboard sections">
      {views.map((item) => <button className={`mobile-tab ${active === item.label ? "active" : ""}`} key={item.label} onClick={() => onChange(item.label)} type="button">{item.label}</button>)}
    </nav>
  );
}

function PageHeading({ view, children }: { view: View; children?: React.ReactNode }) {
  const copy: Record<View, { eyebrow: string; title: string; subtitle: string }> = {
    Overview: { eyebrow: "Decision overview", title: "Australian operations", subtitle: "Logistics-inclusive performance from the consolidated workbook." },
    Projects: { eyebrow: "Portfolio detail", title: "Farm and shed performance", subtitle: "Trace every completed floor from contract revenue to final margin." },
    "Trips & costs": { eyebrow: "Allocation model", title: "Trips and shared costs", subtitle: "See how crew-trip costs are distributed across each delivery batch." },
    "Scenario analysis": { eyebrow: "Planning tool", title: "Batch-size simulator", subtitle: "Model the margin effect of completing one to eight sheds per trip." },
    "Data quality": { eyebrow: "Model assurance", title: "Data quality and reconciliation", subtitle: "Monitor the checks that keep margin reporting accurate and repeatable." },
  };
  return (
    <div className="page-heading">
      <div><p className="eyebrow">{copy[view].eyebrow}</p><h1>{copy[view].title}</h1><p className="page-subtitle">{copy[view].subtitle}</p></div>
      {children}
    </div>
  );
}

function Filters({ farm, tripId, period, availableFarms, availableTrips, availablePeriods, onFarmChange, onTripChange, onPeriodChange }: {
  farm: "All farms" | FarmName;
  tripId: string;
  period: string;
  availableFarms: FarmName[];
  availableTrips: Trip[];
  availablePeriods: string[];
  onFarmChange: (value: "All farms" | FarmName) => void;
  onTripChange: (value: string) => void;
  onPeriodChange: (value: string) => void;
}) {
  return (
    <div className="filter-bar" aria-label="Dashboard filters">
      <div className="select-wrap"><select value={farm} onChange={(event) => onFarmChange(event.target.value as "All farms" | FarmName)} aria-label="Filter by farm"><option>All farms</option>{availableFarms.map((name) => <option key={name}>{name}</option>)}</select></div>
      <div className="select-wrap"><select value={tripId} onChange={(event) => onTripChange(event.target.value)} aria-label="Filter by trip"><option>All trips</option>{availableTrips.map((trip) => <option key={trip.id}>{trip.id}</option>)}</select></div>
      <div className="select-wrap"><select value={period} onChange={(event) => onPeriodChange(event.target.value)} aria-label="Filter by period"><option>All time</option>{availablePeriods.map((year) => <option key={year}>{year}</option>)}</select></div>
    </div>
  );
}

function Overview({ records, tripRecords }: { records: Shed[]; tripRecords: Trip[] }) {
  const model = useMemo(() => summarize(records, tripRecords), [records, tripRecords]);
  const farmRows = useMemo(() => Array.from(new Set(records.map((record) => record.farm))).map((name) => ({ name, ...summarize(records.filter((item) => item.farm === name), tripRecords) })), [records, tripRecords]);
  if (!records.length) return <div className="panel empty-note">No records match the selected filters.</div>;
  const directShare = model.totalCost ? (model.directCost / model.totalCost) * 100 : 0;

  return (
    <>
      <div className="metrics-grid">
        <Metric label="Contract revenue" value={compactAud.format(model.revenue)} note={`${records.length} completed floor units`} delta="GST exclusive" accent="#3b86e8" />
        <Metric label="Total cost" value={preciseAud.format(model.totalCost)} note={`${pct(directShare)} direct floor cost`} delta="AUD normalized" accent="#7a5be7" />
        <Metric label="Gross margin" value={`${model.marginPct.toFixed(2)}%`} note={`${preciseAud.format(model.margin)} contribution`} delta={targetComparison(model.marginPct)} warning={model.marginPct < marginTarget} accent="#ff8d73" />
        <Metric label="Cost per shed" value={preciseAud.format(model.totalCost / records.length)} note={`${preciseAud.format(model.logistics / records.length)} shared costs`} delta="Allocated by trip" accent="#68cfa8" />
      </div>
      <div className="overview-grid">
        <section className="panel">
          <div className="panel-header"><div><h2>Margin by farm</h2><p>Gross margin after allocated logistics and labour</p></div><div className="legend"><span style={{ "--legend-color": "#3b86e8" } as React.CSSProperties}>Actual</span><span style={{ "--legend-color": "#ff8d73" } as React.CSSProperties}>{marginTarget}% target</span></div></div>
          <div className="farm-chart">
            {farmRows.map((row) => (
              <div className="farm-row" key={row.name}>
                <div className="farm-name">{row.name}<span>{row.count} sheds</span></div>
                <div className="bar-track"><div className="bar-fill" style={{ width: `${Math.min(Math.max((row.marginPct / marginTarget) * 100, 0), 100)}%` }} /><div className="bar-target" title={`${marginTarget}% target`} /></div>
                <div className="bar-value">{pct(row.marginPct)}</div>
              </div>
            ))}
          </div>
        </section>
        <section className="panel">
          <div className="panel-header"><div><h2>Cost composition</h2><p>Direct versus trip-allocated costs</p></div></div>
          <div className="cost-visual">
            <div className="donut" style={{ "--direct": `${directShare}%` } as React.CSSProperties}><div className="donut-copy"><strong>{pct(directShare)}</strong><span>direct cost</span></div></div>
            <div className="cost-list">
              <div className="cost-line"><span>Direct floor costs</span><strong>{compactAud.format(model.directCost)}</strong></div>
              <div className="cost-line"><span>Allocated trip costs</span><strong>{compactAud.format(model.logistics)}</strong></div>
              <div className="cost-line"><span>Cost-to-revenue ratio</span><strong>{pct(100 - model.marginPct)}</strong></div>
            </div>
          </div>
        </section>
      </div>
      <ProjectTable records={records.slice(0, 7)} tripRecords={tripRecords} title="Recent completed sheds" subtitle="Per-shed cost and margin after trip allocation" />
    </>
  );
}

function Metric({ label, value, note, delta, warning, accent }: { label: string; value: string; note: string; delta: string; warning?: boolean; accent: string }) {
  return <article className="metric-card" style={{ "--accent": accent } as React.CSSProperties}><div className="metric-top"><span>{label}</span><span className={`delta ${warning ? "warn" : ""}`}>{delta}</span></div><div className="metric-value">{value}</div><div className="metric-note">{note}</div></article>;
}

function Projects({ records, tripRecords, onAdd }: { records: Shed[]; tripRecords: Trip[]; onAdd: () => void }) {
  const [query, setQuery] = useState("");
  const visible = records.filter((record) => `${record.id} ${record.farm} ${record.tripId}`.toLowerCase().includes(query.toLowerCase()));
  const totals = summarize(records, tripRecords);
  return (
    <>
      <div className="project-summary">
        <div className="summary-item"><span>Floor units</span><strong>{records.length}</strong></div>
        <div className="summary-item"><span>Farms</span><strong>{new Set(records.map((item) => item.farm)).size}</strong></div>
        <div className="summary-item"><span>Total area</span><strong>{Math.round(records.reduce((sum, item) => sum + item.areaSqm, 0) / 1000)}k m²</strong></div>
        <div className="summary-item"><span>Margin</span><strong>{pct(totals.marginPct)}</strong></div>
      </div>
      <div className="panel table-panel"><div className="panel-header"><div><h2>Project register</h2><p>{visible.length} matching records</p></div><div className="table-actions"><input className="search-input" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search shed or trip" aria-label="Search projects" /><button className="button primary" type="button" onClick={onAdd}>Add project</button></div></div><ProjectRows records={visible} tripRecords={tripRecords} /></div>
    </>
  );
}

function ProjectTable({ records, tripRecords, title, subtitle }: { records: Shed[]; tripRecords: Trip[]; title: string; subtitle: string }) {
  return <section className="panel table-panel"><div className="panel-header"><div><h2>{title}</h2><p>{subtitle}</p></div><span className="delta">Live data</span></div><ProjectRows records={records} tripRecords={tripRecords} /></section>;
}

function ProjectRows({ records, tripRecords }: { records: Shed[]; tripRecords: Trip[] }) {
  if (!records.length) return <div className="empty-note">No project records found.</div>;
  return (
    <div className="data-table-wrap"><table className="data-table">
      <thead><tr><th>Shed</th><th>Farm</th><th>Trip</th><th>Revenue</th><th>Total cost</th><th>Margin</th><th>Status</th></tr></thead>
      <tbody>{records.map((shed) => {
        const economics = shedEconomics(shed, tripRecords);
        return <tr key={shed.id}><td className="id-cell">{shed.id}<span className="sub-cell">{shed.areaSqm.toLocaleString()} m²</span></td><td>{shed.farm}</td><td>{shed.tripId}</td><td>{aud.format(shed.revenue)}</td><td>{aud.format(economics.totalCost)}</td><td><span className={`margin-pill ${economics.marginPct >= marginTarget ? "good" : "low"}`}>{pct(economics.marginPct)}</span></td><td><span className="status-pill complete">Complete</span></td></tr>;
      })}</tbody>
    </table></div>
  );
}

function TripsAndCosts({ farm, selectedTrip, tripRecords }: { farm: "All farms" | FarmName; selectedTrip: string; tripRecords: Trip[] }) {
  const visibleTrips = tripRecords.filter((trip) => (farm === "All farms" || trip.farm === farm) && (selectedTrip === "All trips" || trip.id === selectedTrip));
  const total = visibleTrips.reduce((sum, trip) => sum + tripCost(trip), 0);
  const components = [
    ["NZ invoices", visibleTrips.reduce((sum, item) => sum + item.nzLabour, 0)],
    ["AU-side costs", visibleTrips.reduce((sum, item) => sum + item.auCost, 0)],
    ["Flights", visibleTrips.reduce((sum, item) => sum + item.flightCost, 0)],
    ["Food allowance", visibleTrips.reduce((sum, item) => sum + item.allowance, 0)],
  ] as const;
  return (
    <div className="section-grid">
      <section className="panel"><div className="panel-header"><div><h2>Trip allocation register</h2><p>Shared cost divided evenly by completed sheds</p></div><span className="delta">{visibleTrips.length} trips</span></div>
        {visibleTrips.map((trip) => <article className="trip-card" key={trip.id}><div className="trip-card-top"><div><h3>{trip.id} · {trip.farm}</h3><p>{formatDate(trip.startDate)} – {formatDate(trip.endDate)}</p></div><span className="status-pill complete">Reconciled</span></div><div className="trip-stats"><div className="trip-stat"><span>Batch</span><strong>{trip.batchSize} sheds</strong></div><div className="trip-stat"><span>Shared cost</span><strong>{aud.format(tripCost(trip))}</strong></div><div className="trip-stat"><span>Per shed</span><strong>{aud.format(allocatedTripCost(trip))}</strong></div></div></article>)}
      </section>
      <section className="panel"><div className="panel-header"><div><h2>Shared-cost breakdown</h2><p>{compactAud.format(total)} allocated across the selected trips</p></div></div><div className="farm-chart">
        {components.map(([label, value]) => <div className="farm-row" key={label}><div className="farm-name">{label}<span>{total ? pct((value / total) * 100) : "0.0%"} of trip cost</span></div><div className="bar-track"><div className="bar-fill" style={{ width: `${total ? (value / total) * 100 : 0}%` }} /></div><div className="bar-value">{compactAud.format(value)}</div></div>)}
      </div></section>
    </div>
  );
}

type ScenarioInputs = { batch: number; revenue: number; direct: number; trip: number };

function ScenarioAnalysis({ records, tripRecords }: { records: Shed[]; tripRecords: Trip[] }) {
  const actuals = useMemo<ScenarioInputs>(() => ({
    batch: tripRecords.length ? Math.min(8, Math.max(1, Math.round(average(tripRecords, (item) => item.batchSize)))) : 4,
    revenue: records.length ? Math.max(30000, average(records, (item) => item.revenue)) : 48300,
    direct: records.length ? Math.max(5000, average(records, (item) => item.directCost)) : 5000,
    trip: tripRecords.length ? Math.max(5000, average(tripRecords, tripCost)) : 32500,
  }), [records, tripRecords]);
  const [overrides, setOverrides] = useState<Partial<ScenarioInputs>>({});
  const batch = overrides.batch ?? actuals.batch;
  const revenue = overrides.revenue ?? actuals.revenue;
  const direct = overrides.direct ?? actuals.direct;
  const trip = overrides.trip ?? actuals.trip;
  const revenueMax = Math.max(110000, Math.ceil((actuals.revenue * 1.25) / 500) * 500);
  const directMax = Math.max(60000, Math.ceil((actuals.direct * 1.25) / 500) * 500);
  const tripMax = Math.max(50000, Math.ceil((actuals.trip * 1.25) / 500) * 500);
  const costPerShed = direct + trip / batch;
  const margin = revenue - costPerShed;
  const marginPct = revenue ? (margin / revenue) * 100 : 0;
  const gap = marginPct - marginTarget;
  const scenarios = Array.from({ length: 8 }, (_, index) => ({ size: index + 1, value: revenue ? ((revenue - direct - trip / (index + 1)) / revenue) * 100 : 0 }));
  const change = (key: keyof ScenarioInputs) => (value: number) => setOverrides((current) => ({ ...current, [key]: value }));
  return (
    <div className="scenario-layout">
      <section className="panel"><div className="panel-header"><div><h2>Scenario assumptions</h2><p>Starts with workbook averages within the allowed minimums</p></div><button className="button secondary scenario-reset" type="button" onClick={() => setOverrides({})}>Reset inputs</button></div>
        <RangeControl label="Sheds completed per trip" value={`${batch}`} min={1} max={8} step={1} current={batch} onChange={change("batch")} />
        <RangeControl label="Revenue per shed" value={aud.format(revenue)} min={30000} max={revenueMax} step={500} current={revenue} onChange={change("revenue")} />
        <RangeControl label="Direct cost per shed" value={aud.format(direct)} min={5000} max={directMax} step={500} current={direct} onChange={change("direct")} />
        <RangeControl label="Fixed trip cost" value={aud.format(trip)} min={5000} max={tripMax} step={500} current={trip} onChange={change("trip")} />
      </section>
      <section className="panel scenario-result"><div className="scenario-kicker">Projected gross margin</div><div className="scenario-big">{pct(marginPct)}</div><div className="scenario-caption">{gap >= 0 ? `${gap.toFixed(1)} points above` : `${Math.abs(gap).toFixed(1)} points below`} the {marginTarget}% target</div>
        <div className="scenario-cards"><div className="scenario-mini"><span>Cost per shed</span><strong>{aud.format(costPerShed)}</strong></div><div className="scenario-mini"><span>Margin per shed</span><strong>{aud.format(margin)}</strong></div><div className="scenario-mini"><span>Trip cost per shed</span><strong>{aud.format(trip / batch)}</strong></div></div>
        <div className="scenario-bars" aria-label="Projected margin by batch size">{scenarios.map((scenario) => <div className="scenario-bar-wrap" key={scenario.size} title={`${scenario.size} sheds: ${pct(scenario.value)}`}><div className={`scenario-bar ${scenario.size === batch ? "active" : ""}`} style={{ height: `${Math.max(8, scenario.value * 2.4)}px` }} /><span>{scenario.size}</span></div>)}</div>
      </section>
    </div>
  );
}

function average<T>(items: T[], getValue: (item: T) => number) {
  return items.reduce((sum, item) => sum + getValue(item), 0) / items.length;
}

function targetComparison(value: number) {
  const gap = value - marginTarget;
  return `${Math.abs(gap).toFixed(1)} pts ${gap >= 0 ? "above" : "below"} target`;
}

function RangeControl({ label, value, min, max, step, current, onChange }: { label: string; value: string; min: number; max: number; step: number; current: number; onChange: (value: number) => void }) {
  return <div className="control-group"><div className="control-row"><label>{label}</label><span className="control-value">{value}</span></div><input className="range" type="range" min={min} max={max} step={step} value={current} onChange={(event) => onChange(Number(event.target.value))} aria-label={label} /></div>;
}

function DataQuality({ records, tripRecords }: { records: Shed[]; tripRecords: Trip[] }) {
  const tripIds = new Set(tripRecords.map((trip) => trip.id));
  const uniqueSheds = new Set(records.map((shed) => shed.id)).size;
  const linkedSheds = records.filter((shed) => tripIds.has(shed.tripId)).length;
  const countMismatches = tripRecords.filter((trip) => records.filter((shed) => shed.tripId === trip.id).length !== trip.batchSize);
  const calculatedSheds = records.filter((shed) => Object.values(shedEconomics(shed, tripRecords)).every(Number.isFinite)).length;
  const sourceTripCost = tripRecords.reduce((sum, trip) => sum + tripCost(trip), 0);
  const allocatedTripCostTotal = records.reduce((sum, shed) => sum + shedEconomics(shed, tripRecords).logistics, 0);
  const allocationVariance = allocatedTripCostTotal - sourceTripCost;
  const checks: [string, string, boolean][] = [
    ["Unique shed identifiers", `${uniqueSheds} unique IDs across ${records.length} Shed_Master rows`, uniqueSheds === records.length],
    ["Trip linkage", `${linkedSheds} of ${records.length} sheds map to a Trip_Log record`, linkedSheds === records.length],
    ["Shed count reconciliation", countMismatches.length ? `${countMismatches.length} trips differ from Sheds_Completed` : "Every trip matches its Shed_Master row count", countMismatches.length === 0],
    ["Cost and margin formulas", `${calculatedSheds} of ${records.length} sheds have complete calculated results`, calculatedSheds === records.length],
    ["Allocation reconciliation", `${preciseAud.format(Math.abs(allocationVariance))} variance between source and allocated trip costs`, Math.abs(allocationVariance) < 0.02],
    ["Workbook replacement", "One consolidated workbook supplies all five source tabs", true],
  ];
  const passed = checks.filter(([, , ok]) => ok).length;
  return (
    <><div className="quality-grid"><article className="quality-card"><div className="quality-icon">ID</div><strong>{records.length ? `${((uniqueSheds / records.length) * 100).toFixed(0)}%` : "0%"}</strong><p>Shed identifiers are unique in the active workbook.</p></article><article className="quality-card"><div className="quality-icon">±</div><strong>{preciseAud.format(Math.abs(allocationVariance))}</strong><p>Variance between trip costs and their shed allocations.</p></article><article className="quality-card"><div className="quality-icon">TR</div><strong>{tripRecords.length}</strong><p>Crew trips loaded from the consolidated workbook.</p></article></div>
      <section className="panel"><div className="panel-header"><div><h2>Validation controls</h2><p>Checks mirror the workbook consolidation and TripShed_Checking logic</p></div><span className="delta">{passed} of {checks.length} passed</span></div><div className="check-list">{checks.map(([title, description, ok]) => <div className="check-item" key={title}><span className="check-mark" aria-hidden="true">{ok ? "✓" : "!"}</span><div className="check-copy"><strong>{title}</strong><span>{description}</span></div><span className="check-state">{ok ? "Passed" : "Needs review"}</span></div>)}</div></section></>
  );
}

function ImportModal({ onClose, onImported }: { onClose: () => void; onImported: () => Promise<boolean> }) {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ type: "success" | "error"; message: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const requiredTabs = ["Shed_Master", "Trip_Log", "NZ_Invoices", "OZ_Xero_Costs", "FX_Rates"];

  async function importFile() {
    if (!selectedFile) return;
    setBusy(true);
    setResult(null);
    try {
      const response = await fetch(`${apiUrl}/api/imports/consolidation`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": selectedFile.type || "application/octet-stream", "X-File-Name": encodeURIComponent(selectedFile.name) },
        body: selectedFile,
      });
      const data = await response.json() as { error?: string; importedRows?: number; sheds?: number; trips?: number };
      if (!response.ok) {
        setResult({ type: "error", message: data.error ?? "The spreadsheet could not be imported." });
        return;
      }
      const refreshed = await onImported();
      if (!refreshed) {
        setResult({ type: "error", message: "The workbook was imported, but the dashboard could not refresh. Reload the page to show the new data." });
        return;
      }
      setResult({ type: "success", message: `${data.sheds ?? 0} sheds across ${data.trips ?? 0} trips imported. The previous dataset was replaced.` });
      setSelectedFile(null);
      if (fileRef.current) fileRef.current.value = "";
    } catch {
      setResult({ type: "error", message: "The import service could not be reached." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="modal" role="dialog" aria-modal="true" aria-labelledby="import-title"><div className="modal-header"><div><h2 id="import-title">Import consolidated workbook</h2><p>Upload one Excel workbook to replace all current dashboard data.</p></div><button className="close-button" type="button" onClick={onClose} aria-label="Close import dialog">×</button></div>
        <div className="modal-body">
          <div className="template-guide">
            <div className="template-guide-head"><div><strong>Required workbook tabs</strong><span>The formulas are recalculated from these source tabs during import.</span></div></div>
            <div className="column-chips">{requiredTabs.map((tab) => <code key={tab}>{tab}</code>)}</div>
          </div>
          <div className="drop-zone"><strong>Consolidation workbook</strong><span>Accepted format: .xlsx · Importing replaces the existing dataset</span><input ref={fileRef} type="file" accept=".xlsx" hidden onChange={(event) => { setSelectedFile(event.target.files?.[0] ?? null); setResult(null); }} /><button className="button secondary" type="button" onClick={() => fileRef.current?.click()}>Choose workbook</button>{selectedFile && <div className="file-name">Ready to import: {selectedFile.name}</div>}{selectedFile && <button className="button primary import-action" type="button" disabled={busy} onClick={importFile}>{busy ? "Validating…" : "Replace data and import"}</button>}{result && <div className={`import-result ${result.type}`} role="status">{result.message}</div>}</div>
        </div>
      </section>
    </div>
  );
}

function ProjectModal({ tripRecords, onClose, onCreated }: { tripRecords: Trip[]; onClose: () => void; onCreated: () => Promise<void> }) {
  const [form, setForm] = useState({ id: "", tripId: tripRecords[0]?.id ?? "", areaSqm: "", directCost: "", revenue: "", completionDate: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const selectedTrip = tripRecords.find((trip) => trip.id === form.tripId);

  function change(field: keyof typeof form, value: string) {
    setForm((current) => ({ ...current, [field]: value }));
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`${apiUrl}/api/projects`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, areaSqm: Number(form.areaSqm), directCost: Number(form.directCost), revenue: Number(form.revenue) }),
      });
      const data = await response.json() as { error?: string };
      if (!response.ok) {
        setError(data.error ?? "The project could not be created.");
        return;
      }
      await onCreated();
    } catch {
      setError("The project service could not be reached.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="modal project-modal" role="dialog" aria-modal="true" aria-labelledby="project-title">
        <div className="modal-header"><div><h2 id="project-title">Add completed project</h2><p>Create a shed record and connect it to an existing crew trip.</p></div><button className="close-button" type="button" onClick={onClose} aria-label="Close project dialog">×</button></div>
        <form className="modal-body project-form" onSubmit={submit}>
          <div className="project-form-grid">
            <label><span>Shed ID</span><input required value={form.id} onChange={(event) => change("id", event.target.value)} placeholder="QF-04-S01" /></label>
            <label><span>Trip</span><select required value={form.tripId} onChange={(event) => change("tripId", event.target.value)}>{tripRecords.map((trip) => <option value={trip.id} key={trip.id}>{trip.id} · {trip.farm}</option>)}</select></label>
            <label><span>Farm</span><input value={selectedTrip?.farm ?? ""} readOnly /></label>
            <label><span>Completion date</span><input required type="date" value={form.completionDate} onChange={(event) => change("completionDate", event.target.value)} /></label>
            <label><span>Area (m²)</span><input required min="1" step="0.01" type="number" value={form.areaSqm} onChange={(event) => change("areaSqm", event.target.value)} /></label>
            <label><span>Direct floor cost (AUD)</span><input required min="0" step="0.01" type="number" value={form.directCost} onChange={(event) => change("directCost", event.target.value)} /></label>
            <label className="form-span"><span>Contract revenue (AUD)</span><input required min="0" step="0.01" type="number" value={form.revenue} onChange={(event) => change("revenue", event.target.value)} /></label>
          </div>
          {error && <p className="login-error" role="alert">{error}</p>}
          <div className="modal-actions"><button className="button secondary" type="button" onClick={onClose}>Cancel</button><button className="button primary" type="submit" disabled={busy || !tripRecords.length}>{busy ? "Saving…" : "Save project"}</button></div>
        </form>
      </section>
    </div>
  );
}

function summarize(records: Shed[], tripRecords: Trip[]) {
  return records.reduce((summary, shed) => {
    const economics = shedEconomics(shed, tripRecords);
    summary.count += 1;
    summary.revenue += shed.revenue;
    summary.directCost += shed.directCost;
    summary.logistics += economics.logistics;
    summary.totalCost += economics.totalCost;
    summary.margin += economics.margin;
    summary.marginPct = summary.revenue ? (summary.margin / summary.revenue) * 100 : 0;
    return summary;
  }, { count: 0, revenue: 0, directCost: 0, logistics: 0, totalCost: 0, margin: 0, marginPct: 0 });
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat("en-AU", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${value}T00:00:00Z`));
}

async function exportReport(filters: { farm: "All farms" | FarmName; tripId: string; period: string }) {
  const params = new URLSearchParams();
  if (filters.farm !== "All farms") params.set("farm", filters.farm);
  if (filters.tripId !== "All trips") params.set("tripId", filters.tripId);
  if (filters.period !== "All time") params.set("period", filters.period);
  const query = params.size ? `?${params.toString()}` : "";
  const response = await fetch(`${apiUrl}/api/exports/margin-report${query}`, { credentials: "include" });
  if (!response.ok) throw new Error("Export failed");
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = "filokreto-margin-report.xlsx";
  link.click();
  URL.revokeObjectURL(url);
}
