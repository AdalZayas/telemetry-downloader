import { Badge } from "@/components/ui/badge"
import { lapStatuses, type Lap } from "@/lib/telemetry"

export function LapBadges({ lap, fastest = false }: { lap: Lap; fastest?: boolean }) {
  return <>
    {fastest && <Badge variant="outline" className="border-violet-400/40 bg-violet-400/10 text-violet-300">Más rápida</Badge>}
    {lapStatuses(lap).map(({ label, color }) => (
      <Badge key={label} variant="outline" className={color === "pit"
        ? "border-sky-400/35 bg-sky-400/10 text-sky-300"
        : "border-gold/35 bg-gold/10 text-gold"}>
        {label}
      </Badge>
    ))}
  </>
}
