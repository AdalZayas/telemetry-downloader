import { useEffect, useState } from "react"
import { ChevronDown, ChevronRight, Flag, Layers, Timer } from "lucide-react"
import { LapBadges } from "@/components/lap-badges"
import { LoadingIcon } from "@/components/loading-icon"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { recordInteraction } from "@/lib/diagnostics"
import { findDriverEvents, findEventLaps, message, type DrivingEvent, type Filter } from "@/lib/garage"
import { driverName, fastestCleanLap, groupLapsByDriver, lapsForPilot, lapTime, sessionName, type Lap, type User } from "@/lib/telemetry"

type Selection = {
  active?: string
  selected: ReadonlyMap<string, Lap>
  onPreview: (lap: Lap, fastest: boolean) => void
  onToggle: (laps: readonly Lap[]) => void
}

const day = new Intl.DateTimeFormat("es-MX", { dateStyle: "medium" })
const hour = new Intl.DateTimeFormat("es-MX", { timeStyle: "short" })

function dateText(value?: string, formatter = day) {
  const date = value ? new Date(value) : null
  return date && Number.isFinite(date.getTime()) ? formatter.format(date) : "—"
}

function Sessions({ laps, active, selected, onPreview, onToggle }: Selection & { laps: Lap[] }) {
  const [closed, setClosed] = useState<Set<string>>(new Set())
  return [...groupLapsByDriver(laps).values()].flatMap(({ name, sessions }) => [...sessions].map(([key, session]) => {
    const first = session[0]
    const open = !closed.has(key)
    const fastestId = fastestCleanLap(session)?.id
    const title = sessionName(first) + (first.session == null ? "" : ` · sesión ${first.session}`)
    const allSelected = session.every((lap) => selected.has(lap.id))
    const action = allSelected ? "Quitar todas" : "Seleccionar todas"
    return (
      <section key={key} className="border-t">
        <div className="flex items-center gap-1 pr-2">
          <button type="button" aria-expanded={open} onClick={() => {
            if (!open) void recordInteraction("session_opened")
            setClosed((previous) => {
              const next = new Set(previous)
              if (next.has(key)) next.delete(key)
              else next.add(key)
              return next
            })
          }} className="flex min-w-0 flex-1 items-center gap-2 px-4 py-2.5 text-left hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
            {open ? <ChevronDown size={14} className="shrink-0 text-muted-foreground" /> : <ChevronRight size={14} className="shrink-0 text-muted-foreground" />}
            <span className="flex-1 text-xs font-semibold">{title}</span>
            <Badge variant="outline" className="font-mono text-muted-foreground">{session.length}</Badge>
          </button>
          <Button size="sm" variant="outline" aria-label={`${action} las vueltas de ${title}`} onClick={() => onToggle(session)}>
            {action}
          </Button>
        </div>
        {open && session.map((lap) => {
          const fastest = lap.id === fastestId
          return (
            <div key={lap.id} className={`flex items-center gap-1 border-t border-border/55 pl-6 pr-2 ${active === lap.id ? "bg-primary/10" : "hover:bg-accent/60"}`}>
              <input type="checkbox" className="size-4 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-ring" aria-label={`Seleccionar vuelta ${lap.lapNumber ?? lap.id} de ${name}`} checked={selected.has(lap.id)} onChange={() => onToggle([lap])} />
              <button type="button" onClick={() => onPreview(lap, fastest)} aria-current={active === lap.id ? "true" : undefined} className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-2 text-left focus-visible:outline-2 focus-visible:outline-ring">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs font-medium">Vuelta {lap.lapNumber ?? "—"}</span>
                  <span className="block truncate font-mono text-[10px] text-muted-foreground">{dateText(lap.startTime, hour)}{lap.canViewTelemetry === false ? " · CSV restringido" : ""}</span>
                  <span className="flex flex-wrap gap-1.5 [&:not(:empty)]:mt-1.5"><LapBadges lap={lap} fastest={fastest} /></span>
                </span>
                <span className={`inline-flex shrink-0 items-center gap-1 font-mono text-xs tabular-nums ${fastest ? "font-semibold text-violet-300" : active === lap.id ? "text-primary" : "text-gold"}`}><Timer size={13} />{lapTime(lap.lapTime)}</span>
              </button>
            </div>
          )
        })}
      </section>
    )
  }))
}

function EventSessions({ event, filter, pilot, initialOpen, ...selection }: Selection & {
  event: DrivingEvent; filter: Filter; pilot: User; initialOpen: boolean
}) {
  const [open, setOpen] = useState(initialOpen)
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ laps?: Lap[]; limited?: boolean; error?: string }>()
  useEffect(() => {
    if (!open || result) return
    let current = true
    void findEventLaps(event.id, filter, pilot.slug ?? pilot.id ?? "").then(
      ({ items, limited }) => { if (current) setResult({ laps: lapsForPilot(items, pilot, filter), limited }) },
      (error: unknown) => { if (current) setResult({ error: message(error) }) },
    )
    return () => { current = false }
  }, [event.id, filter, pilot, open, result, attempt])
  return (
    <section className="border-b last:border-b-0">
      <button type="button" aria-expanded={open} onClick={() => {
        if (!open) void recordInteraction("session_opened")
        setOpen(!open)
      }} className="flex w-full items-center gap-2 bg-secondary/65 px-4 py-3 text-left hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
        {open ? <ChevronDown size={15} className="shrink-0 text-primary" /> : <ChevronRight size={15} className="shrink-0 text-primary" />}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold">{event.name || event.track?.name || "Evento de Garage61"}</span>
          <span className="block truncate text-xs text-muted-foreground">{dateText(event.startedAt)} · {dateText(event.startedAt, hour)}</span>
        </span>
        {result?.laps && <Badge variant="outline" className="font-mono">{result.laps.length} vueltas</Badge>}
      </button>
      {open && (!result ? <p role="status" className="flex items-center gap-2 px-4 py-3 text-sm text-muted-foreground"><LoadingIcon />Cargando vueltas del evento…</p>
        : result.error ? <div role="alert" className="space-y-2 px-4 py-3 text-sm text-gold">
          <p>{result.error}</p><Button variant="outline" size="sm" onClick={() => { setResult(undefined); setAttempt(attempt + 1) }}>Reintentar</Button>
        </div>
        : <>
          {result.limited && <p className="px-4 py-2 text-xs text-gold">Garage61 restringió el detalle del evento. Se muestran las vueltas disponibles en la búsqueda.</p>}
          {result.laps?.length ? <Sessions laps={result.laps} {...selection} /> : <p className="px-4 py-3 text-sm text-muted-foreground">Sin vueltas para estos filtros.</p>}
        </>)}
    </section>
  )
}

export function SessionResults({ pilot, filter, directLaps, ...selection }: Selection & {
  pilot?: Lap; filter?: Filter; directLaps: Lap[]
}) {
  const [events, setEvents] = useState<DrivingEvent[]>([])
  const [next, setNext] = useState(0)
  const [total, setTotal] = useState<number>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const person = pilot?.driver
  const driver = person?.slug ?? person?.id

  useEffect(() => {
    if (!filter || !driver) return
    let current = true
    void findDriverEvents(filter, driver, 0).then(
      (page) => {
        if (!current) return
        setEvents(page.items)
        setNext(page.items.length)
        setTotal(page.total)
      },
      (failure: unknown) => { if (current) setError(message(failure)) },
    )
    return () => { current = false }
  }, [filter, driver])

  async function loadMore() {
    if (!filter || !driver || busy) return
    setBusy(true)
    setError(undefined)
    try {
      const page = await findDriverEvents(filter, driver, next)
      setEvents((previous) => [...new Map([...previous, ...page.items].map((event) => [event.id, event])).values()])
      setNext(next + page.items.length)
      setTotal(page.items.length ? page.total : next)
    } catch (failure) {
      setError(message(failure))
    } finally {
      setBusy(false)
    }
  }

  const fallback = pilot?.event ? [{ id: pilot.event, track: pilot.track, startedAt: pilot.startTime }] : []
  const visibleEvents = events.length ? events : error && total === undefined ? fallback : []
  return (
    <Card className="min-w-0 gap-0 overflow-hidden bg-card p-0">
      <div className="flex items-center gap-2 border-b px-4 py-3.5">
        <Layers size={17} className="shrink-0 text-primary" />
        <h2 className="truncate text-sm font-semibold">Sesiones{pilot ? ` · ${driverName(pilot.driver)}` : ""}</h2>
      </div>
      {error && <div role="alert" className="space-y-2 border-b p-3 text-sm text-gold">
        <p>{error}</p><Button variant="outline" size="sm" disabled={busy} onClick={() => void loadMore()}>Reintentar</Button>
      </div>}
      <div className="max-h-[66vh] overflow-y-auto">
        {!pilot ? <div className="flex min-h-28 items-center justify-center gap-2 p-4 text-sm text-muted-foreground"><Flag size={16} />Selecciona un piloto</div>
          : !filter ? <Sessions laps={directLaps} {...selection} />
          : !driver || !person ? <p className="p-4 text-sm text-muted-foreground">Garage61 no identificó al piloto.</p>
          : total === undefined && !error ? <p role="status" className="flex items-center gap-2 p-4 text-sm text-muted-foreground"><LoadingIcon />Buscando eventos del piloto…</p>
          : visibleEvents.map((event, index) => (
            <EventSessions key={event.id} event={event} filter={filter} pilot={person} initialOpen={index === 0} {...selection} />
          ))}
        {total === 0 && <p className="p-4 text-sm text-muted-foreground">No se encontraron eventos.</p>}
      </div>
      {total !== undefined && next < total && <div className="border-t p-3"><Button size="sm" variant="outline" className="w-full" disabled={busy} onClick={() => void loadMore()}>{busy ? <><LoadingIcon /><span role="status">Cargando…</span></> : "Cargar más eventos"}</Button></div>}
    </Card>
  )
}
