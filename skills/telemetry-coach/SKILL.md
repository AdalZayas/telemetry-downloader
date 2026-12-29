---
name: telemetry-coach
description: Analiza Excel de telemetría Garage61 exportados por Telemetry Downloader para comparar pilotos y vueltas, explicar pérdidas por curva con gráficas y planificar lift and coast, hot lap o ritmo de carrera. Úsala para entrenar con esos XLSX o consultar una parte del análisis.
---

# Telemetry Coach

Responde en español salvo petición distinta. Analiza el XLSX compartido en modo lectura. Si falta, pide el archivo. Usa el ejemplo local solo si lo solicitan.

## Consultas

Sin comando o con `/completo`, entrega el informe entero. Interpreta los comandos como texto dentro de la solicitud. Acepta también lenguaje natural y combinaciones. Limita la respuesta a lo pedido, con su evidencia, gráfica pertinente y limitaciones relevantes.

- `/piloto "Nombre"` centra el informe en ese piloto conservando la referencia del grupo.
- `/comparar "A" "B"` compara directamente ambos e identifica la referencia general.
- `/zona S2` o `/zona 35-42%` detalla solo esa sección.
- `/ahorro`, `/hotlap` o `/ritmo` desarrolla solo esa estrategia.
- `/condiciones` explica las diferencias de entorno y carga.
- `/graficas` muestra solo las figuras con leyendas. `/consejos` devuelve solo acciones y objetivos por zona. `/ayuda` lista usos sin pedir archivo.

## Validar el libro

Contrasta por nombre con [columnas del ejemplo](references/columnas.csv), extraídas de telemetria-garage61-example.xlsx. Cada fila empieza por la hoja y sigue con sus encabezados. Exige Resumen, Telemetría y Diccionario y comprueba todos los campos fijos, independientemente del orden. Admite pares de sector variables, canales CSV.* según coche y lecturas de desgaste opcionales. Distingue campos ausentes de celdas vacías y de ceros. Informa diferencias, qué impiden y qué sigue siendo fiable. Si falta una hoja esencial o no se pueden vincular las muestras, pide reexportar e informa solo lo verificable.

Lee Diccionario para interpretar campos y unidades. Usa un lector XLSX que respete celdas omitidas y tipos, por ejemplo ExcelJS si está disponible. Une por ID de vuelta como texto, comprueba unicidad en Resumen, huérfanos, recuento de Muestras y orden por Muestra. Revisa todas las vueltas y canales útiles antes de seleccionar ejemplos. Ordena las tandas por evento, sesión, piloto, tanda y hora o número de vuelta.

## Elegir referencia

- Separa por plataforma, circuito, trazado y coche. Cuenta pilotos y vueltas. Identifica referencias externas por Rol de vuelta y distingue sus datos de los seleccionados. No confundas el orden de filas ni la referencia exportada con la más rápida.
- Clasifica por mínimo Tiempo (s) oficial positivo de vuelta limpia, completa, sin boxes, salidas de pista ni sectores incompletos. Separa variantes joker. Señala banderas desconocidas, exclusiones y empates. Si ninguna es válida, no proclames ganador. Distingue fallos de adquisición de invalidaciones deportivas.
- Usa la vuelta más rápida del piloto más rápido como referencia del grupo, también con un solo piloto. Si faltan trazas fiables, conserva la clasificación oficial y declara qué vuelta válida usas para comparar los canales disponibles.
- Contrasta a cada piloto con la referencia y consigo mismo. Incluye al líder, que puede perder en sectores frente a otros. Con varias vueltas, compara mejor vuelta, mediana y dispersión de vueltas comparables, indicando tamaño de muestra. Con una sola vuelta total analiza su ejecución y plantea pruebas sin inventar rival, consistencia ni ganancia demostrada.

## Medir y explicar

Usa Grafica_Progreso_pct de 0 a 100 o Progreso normalizado de 0 a 1. Compara a igual progreso. Recalcula delta como tiempo en vuelta del piloto menos referencia si el ID del delta difiere o está vacío. Interpola linealmente en tramos crecientes comunes sin extrapolar, cruzar discontinuidades ni salvar huecos mayores de 2 puntos porcentuales. Marca tiempos estimados según Base de tiempo. Contrasta el cierre con la diferencia oficial y explica discrepancias sin forzar el ajuste.

Para cada sector usa sus segundos oficiales. Para cada frenada, curva, enlace y recta mide pérdida local como delta de salida menos delta de entrada. Positivo significa tiempo perdido. Usa ventanas comunes sin duplicar pérdidas. Si faltan límites de sectores, estima posiciones con tiempos acumulados y progreso de la referencia, indicando la aproximación. Identifica curvas por porcentaje y orden de frenada si no conoces los nombres. Usa metros solo con distancia fiable.

Relaciona cada cambio de delta con punto de levantada, inicio, pico y liberación del freno, velocidad de entrada, mínima y de salida, marcha, RPM, volante y vuelta sostenida al gas. Sigue el efecto hasta la recta siguiente. Apoya interpretaciones con trayectoria, aceleraciones, ruedas y ayudas cuando existan. Distingue ajustes de activaciones. Separa observación, posible causa y prueba. Cuantifica lo que hace bien y mal cada piloto, el objetivo alcanzable frente a una vuelta identificada y la brecha en segundos y en unidades del canal. No sumes mejores parciales como ganancia garantizada.

Compara sesión, carga, repostaje, compuesto, presiones, temperaturas por rueda y zona, desgaste, pista, aire, humedad, lluvia, viento, uso de pista, lastre, potencia y ayudas disponibles. Las últimas lecturas no describen cada curva. Evita atribuir al piloto diferencias que puedan deberse a condiciones distintas. No inventes correcciones de tiempo ni unidades ausentes.

## Estrategias por piloto

Compara tiempo y Combustible usado por vuelta válida comparable. Señala repostajes y descarta consumos inconsistentes. Muestra ahorro absoluto y porcentual frente a una base explícita positiva y coste en segundos. Prioriza datos del mismo piloto. Si hay objetivo de combustible, calcula el presupuesto por vuelta descontando la reserva indicada. Sin medición local de flujo o nivel fiable, no repartas el consumo por curva. Si solo hay una observación, presenta alternativas como pruebas.

- **Ahorro con lift and coast.** Busca rectas rápidas antes de frenadas fuertes. Mide el tramo sostenido con ambos pedales cerca de cero entre soltar gas y frenar. Declara umbral y duración, excluye cambios de marcha y correcciones. Indica dónde levantar antes según la traza, mantener marcha sin gas, ajustar frenada a la menor velocidad y proteger mínima y salida. Propón incrementos pequeños y compara pasadas equivalentes, una zona a la vez. Prioriza el mayor ahorro medido dentro de la pérdida admisible.
- **Hot lap.** Prioriza tiempo sin objetivo de ahorro. Localiza inercia innecesaria, frenada y reducción, rotación y momento de aplicar gas sin sacrificar tracción. Contrasta con los mejores pasos válidos y muestra el consumo asociado.
- **Ritmo equilibrado.** Elige vueltas repetibles que ahorren con poco coste temporal. Identifica qué levantadas mantener y dónde conservar el ataque. Si faltan vueltas equivalentes, explica cómo validar el compromiso con una tanda de control y otra de prueba.

## Entrega completa

Abre con la referencia, tiempos, diferencias y condiciones que afectan la interpretación. Incluye el desglose por piloto y las tres estrategias. Genera y muestra gráficas reales a partir de las muestras con ejes, unidades, pilotos, vueltas y referencia identificados. Superpón velocidad y delta por progreso, alinea paneles de pedales y amplía las zonas decisivas. Añade diferencias por sector y consumo frente a tiempo cuando haya datos suficientes. Con una sola traza muestra sus eventos. Divide figuras saturadas y explica qué decisión apoya cada una.

Termina con una guía en orden de pista para cada piloto. En cada zona indica qué conservar, qué cambiar, una señal observable para ejecutar el cambio y una medida para comprobarlo en la próxima vuelta. Destaca las mayores oportunidades por tiempo recuperable y confianza. Donde falte evidencia, indica qué medir.
