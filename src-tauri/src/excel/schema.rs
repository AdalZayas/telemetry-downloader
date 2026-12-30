pub const FLAGS: &[(&str, &str)] = &[
    ("clean", "Vuelta limpia"),
    ("incomplete", "Incompleta"),
    ("offtrack", "Fuera de pista"),
    ("pitlane", "Pasó por boxes"),
    ("pitIn", "Entrada a boxes"),
    ("pitOut", "Salida de boxes"),
    ("discontinuity", "Discontinuidad"),
    ("missing", "Datos faltantes"),
    ("joker", "Joker"),
    ("p2p", "Push to pass"),
    ("canViewSetup", "Setup visible"),
    ("ghostAvailable", "Vuelta fantasma disponible"),
];

pub const CONTEXT: &[(&str, &str)] = &[
    ("trackTemp", "Temperatura de pista"),
    ("airTemp", "Temperatura del aire"),
    ("trackUsage", "Uso de pista"),
    ("trackWetness", "Humedad de pista"),
    ("relativeHumidity", "Humedad relativa"),
    ("precipitation", "Precipitación"),
    ("fogLevel", "Niebla"),
    ("clouds", "Nubosidad"),
    ("airDensity", "Densidad del aire"),
    ("airPressure", "Presión del aire"),
    ("windVel", "Velocidad de viento"),
    ("windDir", "Dirección de viento"),
    ("driverRating", "Rating del piloto"),
    ("weightPenalty", "Lastre (kg)"),
    ("powerAdjust", "Ajuste de potencia (%)"),
];

pub const CHART: &[(&str, &str, &str)] = &[
    ("Grafica_Progreso_pct", "% (0–100)", "Eje X de todas las gráficas. Véase Progreso normalizado."),
    ("Grafica_Velocidad", "Unidad velocidad gráfica en Resumen", "Speed. Para iRacing se multiplica por 3.6 para obtener km/h."),
    ("Grafica_Acelerador_pct", "% (0–100)", "Throttle limitado a [0, 1] y multiplicado por 100."),
    ("Grafica_Freno_pct", "% (0–100)", "Brake limitado a [0, 1] y multiplicado por 100."),
    ("Grafica_Marcha", "Código de marcha", "Gear, en escalones. En iRacing −1 representa reversa. La marcha 0 (neutro) deja un hueco y se conserva como CSV.Gear."),
    ("Grafica_Volante", "Unidad volante gráfica en Resumen", "SteeringWheelAngle. Para iRacing se multiplica por 180/π para obtener grados."),
    ("Grafica_RPM", "rev/min", "Valor directo del canal RPM."),
];

pub const DICTIONARY: &[(&str, &str, &str, &str)] = &[
    ("Ambas", "ID de vuelta", "Texto", "Une cada fila de Resumen a todas las muestras de Telemetría. Orden de vueltas por ID. Dentro de cada vuelta, orden original del CSV."),
    ("Ambas", "Celdas vacías", "—", "Dato ausente, canal no disponible o valor excluido según su regla. Un cero es un valor numérico, nunca una ausencia."),
    ("Resumen", "Rol de vuelta", "Texto", "Seleccionada, referencia del delta o ambos. Si se usó una referencia externa a la selección, sus muestras también están en el archivo."),
    ("Resumen", "Tiempo (s)", "s", "Duración oficial de la vuelta según Garage61."),
    ("Resumen", "Base de tiempo", "Texto", "Canal de tiempo realmente usado o indicación de que el tiempo por muestra fue estimado."),
    ("Resumen", "ID de referencia del delta", "Texto", "ID de la vuelta de comparación incluida en este archivo. Vacío si no hay delta calculable."),
    ("Resumen", "Combustible, compuesto y llantas", "Unidades de origen", "Valores de Garage61 y lecturas disponibles en el CSV. Las temperaturas finales son las últimas lecturas de cada una de las zonas 0, 1 y 2."),
    ("Telemetría", "Muestra", "Índice desde 1", "Posición de la muestra en el CSV. Se conservan incluso las filas que no tienen progreso válido para graficar."),
    ("Telemetría", "Tiempo en vuelta (s)", "s", "Resta el primer valor del reloj registrado. Si se estima, escala el índice desde 0 hasta la duración oficial de la vuelta."),
    ("Telemetría", "Progreso normalizado", "Fracción (0–1)", "LapDistPct válido. El cruce de meta al final se normaliza a 1. Las gráficas usan este valor multiplicado por 100."),
    ("Telemetría", "Delta (s)", "s", "Tiempo de esta vuelta menos tiempo de la referencia a igual progreso. La referencia se recorre en progreso creciente y se interpola linealmente. Sin extrapolación ni interpolación en huecos superiores a 2 puntos porcentuales. Positivo = más lento."),
];

pub const CSV_DICTIONARY: &[(&str, &str, &str, &str)] = &[
    ("Telemetría", "CSV.*", "Unidades de origen", "Canales originales de Garage61. El sufijo conserva el nombre del canal, incluidos Gear, LapDistPct y, cuando existan, Lat y Lon."),
];
