import { useEffect, useMemo, useRef, useState } from "react"
import { invoke } from "@tauri-apps/api/core"
import { getVersion } from "@tauri-apps/api/app"
import { Activity, Check, ChevronsUpDown, Download, FileWarning, Link2, ListFilter, LogOut, RefreshCw, Search, TriangleAlert, UserRound, X } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { SessionResults } from "@/components/session-results"
import { LoadingIcon } from "@/components/loading-icon"
import { Preview } from "@/components/preview"
import { catalogs, findLap, findLaps, lapDateAfter, loadLap, message, type Filter } from "@/lib/garage"
import { recordInteraction } from "@/lib/diagnostics"
import { exportLaps, type ExportProgress } from "@/lib/export"
import { driverName, groupLapsByDriver, lapIds, lapTime, type Lap, type LapPreview, type PreviewReference } from "@/lib/telemetry"

type Option = { value: string; label: string }
type Lookup = { filter: Filter; offset: number; total: number }
const dateOptions = [{ value: "today", label: "Hoy" }, { value: "last30", label: "Últimos 30 días" }]

function Picker({ label, value, empty, options, disabled, onChange }: {
  label: string; value: string; empty: string; options: Option[]; disabled?: boolean; onChange: (value: string) => void
}) {
  const [open, setOpen] = useState(false)
  const id = `filter-${label.toLowerCase()}`
  return (
    <div className="grid min-w-0 gap-1.5">
      <Label htmlFor={id} className="text-xs text-muted-foreground">{label}</Label>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button id={id} type="button" variant="outline" disabled={disabled} className="w-full min-w-0 justify-between overflow-hidden bg-background/50 font-normal">
            <span className="min-w-0 truncate">{options.find((item) => item.value === value)?.label ?? empty}</span>
            <ChevronsUpDown className="opacity-60" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-(--radix-popover-trigger-width) min-w-56 p-0">
          <Command>
            <CommandInput placeholder={`Buscar ${label.toLowerCase()}…`} />
            <CommandList>
              <CommandEmpty>Sin coincidencias.</CommandEmpty>
              <CommandGroup>
                {[{ label: empty, value: "" }, ...options].map((item) => (
                  <CommandItem key={item.value} value={`${item.label} ${item.value}`} onSelect={() => { onChange(item.value); setOpen(false) }}>
                    <Check className={value === item.value ? "text-primary" : "opacity-0"} />
                    {item.label}
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
    </div>
  )
}

function ExcelProgress({ progress }: { progress: ExportProgress }) {
  const count = "completed" in progress ? progress : undefined
  const labels = {
    download: "Descargando vueltas de Garage61",
    dialog: "Elige dónde guardar el Excel",
    prepare: "Preparando los datos del Excel",
    rows: "Escribiendo filas del Excel",
    pack: "Comprimiendo y guardando el Excel",
  }
  const stage = progress.phase === "pack" ? 3 : progress.phase === "rows" || progress.phase === "prepare" ? 2 : 1
  return (
    <div className="mb-4 grid gap-2 rounded-lg border bg-card p-3 text-sm">
      <div className="flex flex-wrap justify-between gap-2">
        <span id="excel-progress" role="status">{stage}/3 · {labels[progress.phase]}</span>
        {count && (
          <span className="font-mono text-muted-foreground tabular-nums">
            {count.completed.toLocaleString()} / {count.total.toLocaleString()}
          </span>
        )}
      </div>
      <progress aria-labelledby="excel-progress" value={count?.completed} max={count?.total}
        className="h-2 w-full overflow-hidden rounded-full accent-primary" />
    </div>
  )
}

function App() {
  const [account, setAccount] = useState<Awaited<ReturnType<typeof catalogs>>>()
  const [connecting, setConnecting] = useState(false)
  const [track, setTrack] = useState("")
  const [car, setCar] = useState("")
  const [team, setTeam] = useState("")
  const [period, setPeriod] = useState("")
  const [idText, setIdText] = useState("")
  const [rows, setRows] = useState<Lap[]>([])
  const [lookup, setLookup] = useState<Lookup>()
  const [searched, setSearched] = useState(false)
  const [searching, setSearching] = useState(false)
  const [active, setActive] = useState<Lap>()
  const [loaded, setLoaded] = useState<{ active: Lap; attempt: number; comparison?: PreviewReference; data: LapPreview }>()
  const [previewAttempt, setPreviewAttempt] = useState(0)
  const [reference, setReference] = useState<LapPreview>()
  const [selected, setSelected] = useState<Map<string, Lap>>(new Map())
  const [pilotKey, setPilotKey] = useState<string>()
  const [sessionFilter, setSessionFilter] = useState<Filter>()
  const [searchVersion, setSearchVersion] = useState(0)
  const [activeFastest, setActiveFastest] = useState(false)
  const [exportProgress, setExportProgress] = useState<ExportProgress>()
  const exporting = exportProgress !== undefined
  const [updating, setUpdating] = useState(false)
  const [updateVersion, setUpdateVersion] = useState<string>()
  const [appVersion, setAppVersion] = useState<string>()
  const windows = /Windows/i.test(navigator.userAgent)
  const [checkingOnStartup, setCheckingOnStartup] = useState(windows)
  const startupCheck = useRef<Promise<string | null> | null>(null)
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>()
  useEffect(() => {
    let current = true
    void getVersion().then((version) => { if (current) setAppVersion(version) }).catch(() => {})
    if (windows) {
      startupCheck.current ??= invoke<string | null>("check_update")
      void startupCheck.current.then((version) => {
        if (current && version) setUpdateVersion(version)
      }).catch(() => {}).finally(() => {
        if (current) setCheckingOnStartup(false)
      })
    }
    return () => { current = false }
  }, [windows])

  const comparison = reference?.lap.id === active?.id ? undefined : reference?.reference ?? undefined

  useEffect(() => {
    if (!active) return
    let current = true
    void loadLap(active, comparison).then((data) => {
      if (current) setLoaded({ active, attempt: previewAttempt, comparison, data })
    })
    return () => { current = false }
  }, [active, comparison, previewAttempt])

  const detail = loaded && loaded.active === active && loaded.attempt === previewAttempt
    && loaded.comparison === comparison ? loaded.data : undefined
  const previewing = Boolean(active && !detail)

  const options = useMemo(() => {
    const byLabel = (first: Option, next: Option) => first.label.localeCompare(next.label, "es")
    return {
      tracks: account?.tracks.map((item) => ({ value: String(item.id), label: item.variant ? `${item.name} · ${item.variant}` : item.name })).sort(byLabel) ?? [],
      cars: account?.cars.map((item) => ({ value: String(item.id), label: item.name })).sort(byLabel) ?? [],
      teams: account?.teams.map((item) => ({ value: item.slug, label: item.name })).sort(byLabel) ?? [],
    }
  }, [account])

  const groups = useMemo(() => groupLapsByDriver(rows), [rows])
  const currentPilotKey = pilotKey ?? groups.keys().next().value
  const pilotLaps = currentPilotKey !== undefined
    ? [...(groups.get(currentPilotKey)?.sessions.values() ?? [])].flat()
    : []

  async function connect() {
    void recordInteraction("connect")
    setConnecting(true)
    setNotice(undefined)
    try {
      await invoke("login")
      setAccount(await catalogs())
    } catch (error) {
      await invoke("logout").catch(() => {})
      setNotice({ text: message(error), error: true })
    } finally {
      setConnecting(false)
    }
  }

  async function disconnect() {
    void recordInteraction("disconnect")
    try {
      await invoke("logout")
      setAccount(undefined)
      setRows([])
      setLookup(undefined)
      setActive(undefined)
      setLoaded(undefined)
      setReference(undefined)
      setSelected(new Map())
      setPilotKey(undefined)
      setSessionFilter(undefined)
      setSearched(false)
      setNotice(undefined)
      setIdText("")
      setTrack("")
      setCar("")
      setTeam("")
      setPeriod("")
    } catch (error) {
      setNotice({ text: message(error), error: true })
    }
  }

  async function search(more?: Lookup) {
    if (!account || searching) return
    const ids = more ? [] : lapIds(idText)
    const filter = more?.filter ?? {
      track: Number(track), car: car ? Number(car) : undefined, team: team || undefined, after: lapDateAfter(period),
    }
    if (!ids.length && !filter.track) {
      setNotice({ error: true, text: "Selecciona un circuito o escribe uno o varios IDs de vuelta." })
      return
    }
    void recordInteraction("search")
    setSearching(true)
    setNotice(undefined)
    try {
      let results: Lap[]
      if (ids.length) {
        const found: Lap[] = []
        const failures: string[] = []
        for (const id of ids) {
          try {
            const lap = await findLap(id)
            if (!filter.after || Date.parse(lap.startTime ?? "") >= Date.parse(filter.after)) found.push(lap)
          } catch (error) {
            failures.push(`${id}: ${message(error)}`)
          }
        }
        results = found
        setLookup(undefined)
        if (failures.length) setNotice({ text: failures.join("\n"), error: true })
      } else {
        const offset = more?.offset ?? 0
        const page = await findLaps(filter, offset, { grouped: true })
        results = page.items
        const next = offset + page.items.length
        setLookup(page.items.length > 0 && next < page.total ? { filter, offset: next, total: page.total } : undefined)
      }
      if (more) {
        setRows((previous) => [...new Map([...previous, ...results].map((lap) => [lap.id, lap])).values()])
      } else {
        setRows(results)
        setActive(undefined)
        setPilotKey(undefined)
        setSessionFilter(ids.length ? undefined : filter)
        setSearchVersion((version) => version + 1)
      }
      setSearched(true)
    } catch (error) {
      void recordInteraction("search_failed")
      setNotice({ error: true, text: message(error) })
    } finally {
      setSearching(false)
    }
  }

  function toggleSelection(laps: readonly Lap[]) {
    void recordInteraction("lap_selected", laps.length)
    setSelected((before) => {
      const next = new Map(before)
      const allSelected = laps.every((lap) => before.has(lap.id))
      for (const lap of laps) {
        if (allSelected) next.delete(lap.id)
        else next.set(lap.id, lap)
      }
      return next
    })
  }

  const exportSelection = selected.size ? [...selected.values()] : active ? [active] : []

  async function updateApp() {
    if (checkingOnStartup || updating || exporting) return
    setUpdating(true)
    setNotice(undefined)
    try {
      if (updateVersion) {
        await invoke("install_update", { version: updateVersion })
      } else {
        const version = await invoke<string | null>("check_update")
        if (version) setUpdateVersion(version)
        else setNotice({ text: "Ya tienes la versión más reciente." })
      }
    } catch (error) {
      setUpdateVersion(undefined)
      setNotice({ text: message(error), error: true })
    } finally {
      setUpdating(false)
    }
  }

  async function download() {
    if (!exportSelection.length || exporting || updating) return
    const total = exportSelection.length
    setExportProgress({ phase: "dialog" })
    setNotice(undefined)
    try {
      await recordInteraction("export_started", total)
      const result = await exportLaps(exportSelection, reference?.lap, setExportProgress)
      if (result) {
        void recordInteraction("export_finished", total)
        const { withoutData } = result
        setNotice({
          text: `Excel guardado con ${total} ${total === 1 ? "vuelta" : "vueltas"}.${
            withoutData ? ` ${withoutData} sin muestras. El motivo se incluye en Resumen.` : ""}`,
        })
      }
    } catch (error) {
      void recordInteraction("export_failed", exportSelection.length)
      setNotice({ text: message(error), error: true })
    } finally {
      setExportProgress(undefined)
    }
  }

  return (
    <>
      <header className="border-b bg-card">
        <div className="mx-auto flex min-h-16 max-w-[1680px] items-center justify-between gap-3 px-4 md:px-7">
          <div className="flex min-w-0 items-center gap-3">
            <div className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary text-primary-foreground"><Activity size={21} strokeWidth={2.6} /></div>
            <span className="truncate text-sm font-bold tracking-wide sm:text-base">Telemetry Downloader</span>
          </div>
          {account ? (
            <div className="flex min-w-0 items-center gap-3">
              <span className="hidden min-w-0 truncate text-sm text-muted-foreground sm:inline"><span className="mr-2 inline-block size-1.5 rounded-full bg-primary" />{driverName(account.user)}</span>
              <Button size="sm" variant="outline" disabled={searching || exporting} onClick={() => void disconnect()}><LogOut /> Desconectar</Button>
            </div>
          ) : (
            <Button size="sm" onClick={() => void connect()} disabled={connecting}>{connecting ? <><LoadingIcon /><span role="status">Esperando al navegador…</span></> : <><Link2 />Conectar Garage61</>}</Button>
          )}
        </div>
      </header>

      <main className="mx-auto max-w-[1680px] px-4 pb-9 pt-6 md:px-7 md:pt-8">
        <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="font-display text-[2.6rem] leading-none font-bold tracking-wide text-foreground">Análisis de vueltas</h1>
            <p className="mt-2 text-sm text-muted-foreground">Sesiones de iRacing · Garage61</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" onClick={() => {
              void invoke("open_diagnostics").catch((error) => setNotice({ text: message(error), error: true }))
            }}><FileWarning /> Registros</Button>
            {windows && (
              <Button variant="outline" disabled={checkingOnStartup || updating || exporting} onClick={() => void updateApp()}>
                {checkingOnStartup || updating ? <LoadingIcon /> : <RefreshCw />}
                {checkingOnStartup || updating ? (updateVersion ? "Descargando actualización…" : "Buscando actualización…")
                  : updateVersion ? `Instalar v${updateVersion}` : "Buscar actualización"}
              </Button>
            )}
            <Button onClick={() => void download()} disabled={!exportSelection.length || exporting || searching || updating} className="min-w-36">
            {exporting ? <><LoadingIcon />Exportando Excel…</> : <><Download />{selected.size ? `Exportar Excel (${selected.size})` : "Exportar Excel"}</>}
            </Button>
          </div>
        </div>
        {exportProgress && <ExcelProgress progress={exportProgress} />}
        {notice && (
          <div role={notice.error ? "alert" : "status"} className={`mb-4 flex max-h-36 items-start gap-2 overflow-auto break-all rounded-lg border p-3 text-sm whitespace-pre-line ${notice.error ? "border-gold/35 bg-gold/5 text-gold" : "border-primary/35 bg-primary/5 text-primary"}`}>
            {notice.error ? <TriangleAlert size={17} className="shrink-0" /> : <Check size={17} className="shrink-0" />}{notice.text}
          </div>
        )}

        <div className="grid items-start gap-4 lg:grid-cols-[minmax(315px,0.7fr)_minmax(0,1.55fr)] xl:grid-cols-[210px_minmax(285px,0.85fr)_minmax(0,1.4fr)]">
          <Card className="min-w-0 gap-0 bg-card p-0 lg:col-span-2 xl:col-span-3">
            <div className="flex items-center gap-2 border-b px-4 py-3.5">
              <ListFilter size={17} className="text-primary" /><h2 className="text-sm font-semibold">Filtros</h2>
            </div>
            <form onSubmit={(event) => { event.preventDefault(); void search() }} className="grid items-start gap-x-4 gap-y-3 p-4 sm:grid-cols-2 lg:grid-cols-[repeat(4,minmax(0,1fr))_minmax(0,1.15fr)_auto]">
              <Picker label="Circuito" value={track} empty="Selecciona un circuito" options={options.tracks} disabled={!account || searching} onChange={setTrack} />
              <Picker label="Coche" value={car} empty="Todos los coches" options={options.cars} disabled={!account || searching} onChange={setCar} />
              <Picker label="Equipo" value={team} empty="Todos los visibles" options={options.teams} disabled={!account || searching} onChange={setTeam} />
              <Picker label="Fecha" value={period} empty="Cualquier fecha" options={dateOptions} disabled={!account || searching} onChange={setPeriod} />
              <div className="grid min-w-0 gap-1.5">
                <Label htmlFor="lap-ids" className="text-xs text-muted-foreground">IDs de vuelta</Label>
                <Input id="lap-ids" placeholder="Separa los IDs por coma" aria-describedby="lap-ids-hint" value={idText} onChange={(event) => setIdText(event.target.value)} disabled={!account || searching} autoComplete="off" spellCheck={false} />
                <p id="lap-ids-hint" className="text-xs text-muted-foreground">Por ID se omiten circuito, coche y equipo.</p>
              </div>
              <Button type="submit" className="w-full self-start sm:col-span-2 lg:col-span-1 lg:mt-[18px]" disabled={!account || searching}>{searching ? <><LoadingIcon /><span role="status">Buscando…</span></> : <><Search />Buscar vueltas</>}</Button>
            </form>
          </Card>

          <Card className="min-w-0 gap-0 overflow-hidden bg-card p-0">
            <div className="flex items-center justify-between gap-2 border-b px-4 py-3.5">
              <div className="flex items-center gap-2"><UserRound size={17} className="text-primary" /><h2 className="text-sm font-semibold">Pilotos</h2></div>
              {groups.size > 0 && <Badge variant="outline">{groups.size}</Badge>}
            </div>
            {!rows.length ? (
              <p className="p-4 text-sm text-muted-foreground">{searching ? "Consultando Garage61…" : searched ? "No se encontraron vueltas" : account ? "Busca vueltas para listar pilotos" : "Conecta Garage61 para buscar vueltas"}</p>
            ) : (
              <div className="max-h-[66vh] overflow-y-auto">
                {[...groups].map(([key, { name }]) => (
                  <button key={key} type="button" aria-pressed={key === currentPilotKey} onClick={() => {
                    if (key !== currentPilotKey) {
                      void recordInteraction("pilot_opened")
                      setPilotKey(key)
                      setActive(undefined)
                    }
                  }} className={`flex w-full items-center gap-2 border-b px-3 py-3 text-left text-sm font-medium last:border-b-0 hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring ${key === currentPilotKey ? "bg-primary/10 text-primary" : ""}`}>
                    <UserRound size={15} className="shrink-0" />
                    <span className="truncate" title={name}>{name}</span>
                  </button>
                ))}
              </div>
            )}
            {lookup && <div className="border-t p-3"><Button variant="outline" size="sm" className="w-full" disabled={searching} onClick={() => void search(lookup)}>{searching ? <><LoadingIcon />Cargando…</> : "Cargar más pilotos"}</Button></div>}
          </Card>

          <div className="grid min-w-0 gap-4">
            <Card className="gap-0 bg-card p-0">
              <div className="flex items-center justify-between gap-2 border-b px-4 py-3.5">
                <div className="flex items-center gap-2"><Download size={16} className="text-primary" /><h2 className="text-sm font-semibold">Vueltas para exportar</h2></div>
                <Badge variant="outline">{selected.size}</Badge>
              </div>
              {selected.size > 0 ? <ul className="flex max-h-32 flex-wrap gap-2 overflow-y-auto p-3">
                {[...selected.values()].map((lap) => (
                  <li key={lap.id} className="min-w-0 max-w-full">
                    <button type="button" onClick={() => toggleSelection([lap])} aria-label={`Quitar vuelta ${lap.lapNumber ?? lap.id} de ${driverName(lap.driver)} (${lapTime(lap.lapTime)})`} className="flex max-w-full items-center gap-1.5 rounded-md border bg-secondary px-2 py-1 text-xs hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring">
                      <span className="truncate">{driverName(lap.driver)} · V{lap.lapNumber ?? "—"} · {lapTime(lap.lapTime)}</span><X size={13} className="shrink-0" />
                    </button>
                  </li>
                ))}
              </ul> : <p className="p-3 text-xs text-muted-foreground">Marca las vueltas que quieras exportar juntas.</p>}
            </Card>
            <SessionResults key={`${searchVersion}:${currentPilotKey ?? ""}`} pilot={pilotLaps[0]} filter={sessionFilter} directLaps={pilotLaps}
              active={active?.id} selected={selected} onToggle={toggleSelection} onPreview={(lap, fastest) => {
                void recordInteraction("lap_opened")
                setActive(lap)
                setActiveFastest(fastest)
              }} />
          </div>

          <div className="min-w-0 lg:col-start-2 xl:col-start-3">
            <Preview lap={active} data={detail} reference={reference} busy={previewing} fastest={activeFastest}
              retry={() => setPreviewAttempt((previous) => previous + 1)}
              toggleReference={() => setReference((previous) => previous?.lap.id === detail?.lap.id ? undefined : detail)} />
          </div>
        </div>
      </main>
      {appVersion && <footer className="mx-auto max-w-[1680px] px-4 pb-6 text-right text-xs text-muted-foreground md:px-7">
        Versión {appVersion}
      </footer>}
    </>
  )
}

export default App
