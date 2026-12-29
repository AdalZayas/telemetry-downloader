import { useMemo } from "react"
import { Activity, CircleGauge, Flag, Fuel, Star, Timer } from "lucide-react"
import { Brush, CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts"
import { Badge } from "@/components/ui/badge"
import { LapBadges } from "@/components/lap-badges"
import { LoadingIcon } from "@/components/loading-icon"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { driverName, lapChartSeries, lapTime, tireReadings, wheels, wheelNames, type Lap, type LapData } from "@/lib/telemetry"

const number = new Intl.NumberFormat("es-MX", { maximumFractionDigits: 3 })
const format = (value?: number | null) => typeof value === "number" && Number.isFinite(value) ? number.format(value) : "—"
const tooltip = { background: "#142019", color: "#f0f6f0", border: "1px solid #293b30", borderRadius: 8 }
const green = "#69e880"
const gold = "#ebc474"
const red = "#ff8585"

type Point = Record<string, number | null>
type Signal = { key: string; label: string; color: string }

function Trace({ title, points, signals, unit = "", percent = false, signed = false, gears = false, zoom = false, formatValue = format }: {
  title: string; points: Point[]; signals: Signal[]; unit?: string; percent?: boolean; signed?: boolean
  gears?: boolean; zoom?: boolean; formatValue?: (value: number) => string
}) {
  const visible = signals.filter(({ key }) => points.some((point) => point[key] != null))
  if (!visible.length) return null
  return (
    <section className="min-w-0 rounded-lg border bg-background/60 p-3 sm:p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{title}</h3>
        <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
          {visible.map((signal) => <span key={signal.key} className="flex items-center gap-1.5">
            <span className="h-1.5 w-1.5 rounded-full" style={{ background: signal.color }} />{signal.label}
          </span>)}
        </div>
      </div>
      <div role={zoom ? "group" : "img"} aria-label={`Gráfica de ${title.toLowerCase()} por progreso de vuelta`}>
        <ResponsiveContainer width="100%" height={zoom ? 185 : 150}>
          <LineChart data={points} syncId="lap-progress" syncMethod="value" margin={{ left: -8, right: 12, top: 5, bottom: 0 }}>
            <CartesianGrid stroke="#493f35" strokeOpacity={0.45} vertical={false} />
            <XAxis type="number" dataKey="progress" domain={["dataMin", "dataMax"]} tickFormatter={(value) => `${format(value)}%`} stroke="#a0b3a6" fontSize={10} tickLine={false} axisLine={false} />
            <YAxis domain={percent ? [0, 100] : signed || gears ? ["auto", "auto"] : [0, "auto"]} allowDecimals={!gears} tickFormatter={gears ? formatValue : undefined} unit={unit} stroke="#a0b3a6" fontSize={10} tickLine={false} axisLine={false} />
            {signed && <ReferenceLine y={0} ifOverflow="extendDomain" stroke="#a0b3a6" strokeDasharray="4 4" />}
            <Tooltip contentStyle={tooltip} itemStyle={{ color: "#f0f6f0" }} labelFormatter={(value, entries) => {
              const elapsed: unknown = entries[0]?.payload?.elapsed
              return `${format(Number(value))}% de vuelta${typeof elapsed === "number" ? ` · ${elapsed.toFixed(3)} s` : ""}`
            }} formatter={(value, name) => [`${formatValue(Number(value))}${unit}`, String(name)]} />
            {visible.map((signal) => <Line key={signal.key} name={signal.label} dataKey={signal.key} type={gears ? "stepAfter" : "linear"} stroke={signal.color} strokeWidth={1.7} dot={false} activeDot={{ r: 3 }} isAnimationActive={false} />)}
            {zoom && <Brush dataKey="progress" height={24} travellerWidth={12} stroke={green} fill="#142019" tickFormatter={(value) => `${format(value)}%`} />}
          </LineChart>
        </ResponsiveContainer>
      </div>
      {zoom && <p className="mt-2 text-xs text-muted-foreground">Mueve los extremos del control para acercar o alejar todas las gráficas.</p>}
    </section>
  )
}

export function Preview({
  lap, data, reference, busy, fastest, toggleReference, retry,
}: {
  lap?: Lap; data?: LapData; reference?: LapData; busy: boolean; fastest: boolean; toggleReference: () => void; retry: () => void
}) {
  const telemetry = data?.telemetry
  const iracing = (data?.lap ?? lap)?.car?.platform === "iracing"
  const series = useMemo(() => data && lapChartSeries(data, reference), [data, reference])
  const delta = series?.delta
  const points = useMemo(() => {
    if (!telemetry || !series) return []
    const points: Point[] = []
    telemetry.rows.forEach((_, index) => {
      const point = series.point(index)
      if (point) points.push(point)
    })
    return points
  }, [telemetry, series])

  if (!lap) return (
    <Card className="min-h-[410px] gap-0 overflow-hidden bg-card p-0">
      <div className="flex items-center gap-2 border-b px-5 py-4 text-sm font-semibold"><Activity size={17} className="text-primary" /> Previsualización</div>
      <div className="telemetry-grid flex min-h-[365px] flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <span className="grid size-12 place-items-center rounded-xl border border-primary/35 bg-card text-primary"><Flag size={22} /></span>
        <p className="text-base font-semibold">Selecciona una vuelta</p>
        <p className="max-w-xs text-sm text-muted-foreground">Aquí podrás revisar sus inputs, el combustible y las llantas.</p>
      </div>
    </Card>
  )

  const info = data?.lap ?? lap
  const isReference = reference?.lap.id === lap.id
  const worn = telemetry?.headers.some((name) => /wear|tread/i.test(name))
  const charts = [
    { title: "Velocidad", unit: iracing ? " km/h" : "", signals: [{ key: "speed", label: "Velocidad", color: green }] },
    { title: "Acelerador y freno", unit: "%", percent: true, signals: [{ key: "throttle", label: "Acelerador", color: green }, { key: "brake", label: "Freno", color: red }] },
    { title: "Marchas", gears: true, formatValue: (value: number) => value === 0 ? "" : iracing && value === -1 ? "R" : format(value), signals: [{ key: "gear", label: "Marcha", color: gold }] },
    { title: "Delta por distancia", unit: " s", signed: true, signals: [{ key: "delta", label: "Delta", color: gold }] },
    { title: "Ángulo de volante", unit: iracing ? "°" : "", signed: true, signals: [{ key: "steer", label: "Volante", color: gold }] },
    { title: "Revoluciones", unit: " RPM", signals: [{ key: "rpm", label: "RPM", color: gold }] },
  ].filter(({ signals }) => signals.some(({ key }) => points.some((point) => point[key] != null)))
  const metrics = [
    { label: "Tiempo de vuelta", value: lapTime(info.lapTime), icon: Timer, color: fastest ? "text-violet-300" : "text-primary" },
    { label: "Combustible usado", value: format(info.fuelUsed), icon: Fuel, color: "text-gold" },
    { label: "Nivel de combustible", value: format(info.fuelLevel), icon: Fuel, color: "text-muted-foreground" },
    { label: "Compuesto · código", value: format(info.tireCompound), icon: CircleGauge, color: "text-muted-foreground" },
  ]
  return (
    <Card className="min-w-0 gap-0 overflow-hidden bg-card p-0">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b p-4 sm:p-5">
        <div className="min-w-0">
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <Badge variant="outline" className="font-mono text-primary">VUELTA {info.lapNumber ?? "—"}</Badge>
            <LapBadges lap={info} fastest={fastest} />
          </div>
          <h2 className="truncate text-lg font-semibold">{info.track?.name ?? "Vuelta de Garage61"}{info.track?.variant ? ` · ${info.track.variant}` : ""}</h2>
          <p className="text-sm text-muted-foreground">{driverName(info.driver)}{info.car?.name ? ` · ${info.car.name}` : ""}</p>
          <p className="mt-1 break-all font-mono text-[11px] text-muted-foreground">ID {info.id}</p>
        </div>
        <Button size="sm" variant={isReference ? "secondary" : "outline"} disabled={!telemetry || busy} onClick={toggleReference} aria-pressed={isReference}>
          <Star className={isReference ? "fill-gold text-gold" : ""} />{isReference ? "Quitar referencia" : "Usar como referencia"}
        </Button>
      </div>
      <div className="grid grid-cols-2 divide-x divide-y border-b bg-background/35 xl:grid-cols-4 xl:divide-y-0">
        {metrics.map(({ label, value, icon: Icon, color }) => (
          <div key={label} className="min-w-0 space-y-1 p-3 sm:p-4">
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground"><Icon className={color} size={14} />{label}</span>
            <p className={`font-mono text-lg font-semibold tabular-nums ${color}`}>{value}</p>
          </div>
        ))}
      </div>
      {busy && <p role="status" className="flex items-center gap-2 p-5 text-sm text-muted-foreground"><LoadingIcon />Descargando detalle y telemetría…</p>}
      {data?.warning && <div className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-4 text-sm">
        <p className="text-gold">{data.warning}</p>
        <Button size="sm" variant="outline" onClick={retry}>Reintentar</Button>
      </div>}
      <Tabs key={lap.id} defaultValue="inputs" className="gap-0">
        <TabsList variant="line" className="w-full justify-start gap-3 overflow-x-auto rounded-none border-b px-4">
          <TabsTrigger value="inputs"><Activity /> Inputs</TabsTrigger>
          <TabsTrigger value="tires"><CircleGauge /> Llantas y combustible</TabsTrigger>
        </TabsList>
        <TabsContent value="inputs" className="space-y-3 p-3 sm:p-4">
          <p className="px-1 text-xs text-muted-foreground">
            {reference && !isReference
              ? delta
                ? `Referencia: ${driverName(reference.lap.driver)} · ${lapTime(reference.lap.lapTime)}. Cuando el CSV carece de tiempo, el delta usa la cadencia estimada.`
                : "Delta no disponible. La referencia debe tener tiempos utilizables y pertenecer al mismo trazado."
              : isReference ? "Selecciona otra vuelta para compararla con esta referencia." : "Marca una vuelta como referencia para calcular el delta al abrir otra del mismo trazado."}
          </p>
          {charts.map((chart, index) => <Trace key={chart.title} {...chart} points={points} zoom={index === 0 && points.length > 1} />)}
          {!busy && !points.length && <p className="p-2 text-sm text-muted-foreground">Esta vuelta no tiene muestras con progreso de pista para graficar.</p>}
        </TabsContent>
        <TabsContent value="tires" className="space-y-4 p-4">
          <dl className="grid grid-cols-2 gap-3 rounded-lg border p-4 text-sm sm:grid-cols-3">
            {[["Nivel de combustible", info.fuelLevel], ["Combustible usado", info.fuelUsed], ["Combustible añadido", info.fuelAdded]].map(([label, value]) => (
              <div key={label}><dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-1 font-mono">{format(typeof value === "number" ? value : null)}</dd></div>
            ))}
          </dl>
          <p className="text-xs text-muted-foreground">Lecturas en las unidades de origen de Garage61. Las tres temperaturas corresponden a las zonas 0, 1 y 2.</p>
          {telemetry && <div className="overflow-x-auto rounded-lg border">
            <table className="w-full text-left text-sm">
              <thead className="bg-muted text-xs text-muted-foreground"><tr>
                {["Rueda", "Presión inicial", "Presión final", "Temperaturas finales", ...(worn ? ["Desgaste final"] : [])].map((label) => <th key={label} scope="col" className="p-3 font-medium">{label}</th>)}
              </tr></thead>
              <tbody>{wheels.map((wheel) => {
                const readings = tireReadings(telemetry, wheel)
                return <tr key={wheel} className="border-t">
                  <th scope="row" className="p-3 font-medium">{wheelNames[wheel]}</th>
                  <td className="p-3 font-mono">{format(readings.firstPressure)}</td>
                  <td className="p-3 font-mono">{format(readings.pressure)}</td>
                  <td className="p-3 font-mono">{readings.temperatures.map(format).join(" / ")}</td>
                  {worn && <td className="p-3 text-xs">{readings.wear.map(({ name, value }) => `${name}: ${format(value)}`).join(" · ") || "—"}</td>}
                </tr>
              })}</tbody>
            </table>
          </div>}
          {!worn && <p className="rounded-md border border-gold/30 bg-gold/5 p-3 text-sm text-gold">Garage61 no entregó mediciones de desgaste para esta vuelta.</p>}
        </TabsContent>
      </Tabs>
    </Card>
  )
}
