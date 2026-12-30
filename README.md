# Telemetry Downloader

Cliente Tauri para consultar vueltas propias y de equipo en Garage61, revisar inputs de iRacing y guardar un Excel listo para analizar.

## Desarrollo

Requiere Node.js 24, Rust y las [dependencias de Tauri del sistema](https://v2.tauri.app/start/prerequisites/).

```sh
npm ci
npm run tauri dev
```

Genera un instalador para el sistema en el que compilas con `npm run tauri build`. Ejecuta `npm test` para las pruebas de frontend y `cargo test --manifest-path src-tauri/Cargo.toml --lib` para las pruebas de telemetría, Excel y el callback de inicio de sesión.

## Iniciar sesión y buscar

Conecta Garage61 en el navegador del sistema. La app usa el cliente OAuth de MTM-endurance-planner, con PKCE y el callback registrado `http://localhost:3000/auth/garage61/callback`. El puerto 3000 debe estar libre al iniciar sesión. Cada persona usa su cuenta. Los tokens se mantienen en la memoria del proceso de escritorio durante esa ejecución.

Filtra por circuito, coche y equipo, o pega uno o varios IDs separados por comas para buscarlos directamente. Usa **Hoy** para buscar desde la medianoche local o **Últimos 30 días** para buscar desde 30 días atrás. Selecciona un piloto y abre un evento para ver sus sesiones con el detalle de vueltas de Garage61. Las vueltas marcadas aparecen encima de las sesiones y se conservan al cambiar de piloto. Marca una vuelta con **Usar como referencia** y abre otra del mismo trazado para comparar el delta. Garage61 puede listar vueltas cuyo detalle o CSV está restringido.

La aplicación hace una solicitud de Garage61 a la vez y respeta las esperas indicadas por la API. Reutiliza los detalles y CSV de las vueltas en un archivo temporal asociado a la sesión.

## Excel

Puedes exportar la vuelta que estás viendo o marcar varias en la lista. **Resumen** contiene una fila por vuelta con IDs, piloto, sesión, tiempos, combustible, compuesto, incidencias y lecturas de llantas disponibles. **Telemetría** contiene una fila por muestra, con las columnas `Grafica_*` que reproducen las gráficas y los canales `CSV.*` en sus unidades de origen. **Diccionario** documenta las unidades, conversiones, valores vacíos y reglas del delta. Las hojas tienen filtros y encabezados fijos.

El nombre propuesto incluye la fecha, hora y un identificador. Si eliges reemplazar un Excel, la versión anterior se conserva hasta que el nuevo archivo se haya escrito por completo.

Si la app se cierra inesperadamente, vuelve a abrirla y pulsa **Registros**. El archivo `crash-*.log` contiene las acciones recientes, la etapa de exportación y los errores que se alcanzaron a registrar. Los cierres forzados pueden quedar registrados sin una causa específica. La app guarda los registros localmente.

Si Garage61 no incluye un canal de tiempo, la app etiqueta la estimación de tiempo de los CSV de iRacing que son compatibles con aproximadamente 60 Hz y cubren la vuelta completa. El delta se calcula a igual progreso. Si se usa una referencia compatible, el Excel incluye también sus muestras, aunque no se haya seleccionado para exportar. El Excel incluye el motivo cuando Garage61 restringe la telemetría. Los campos de desgaste se incluyen si el CSV los trae.

## Telemetry Coach

La skill analiza los Excel exportados por la app, compara pilotos con gráficas y propone ajustes de ritmo y consumo. Desde la raíz del repositorio clonado, elige tu agente en el instalador.

```sh
npx skills add ./skills --skill telemetry-coach
```

La CLI admite Codex, Claude Code, Cursor y [otros agentes](https://github.com/vercel-labs/skills/blob/main/docs/agents.md). Pasa `-g` para instalarla a nivel de usuario. Luego adjunta un Excel y pide «Usa Telemetry Coach para comparar mis vueltas y mostrar dónde pierdo tiempo».

También puedes instalarla directamente desde GitHub con `npx skills add AdalZayas/telemetry-downloader --skill telemetry-coach`.

## Releases en GitHub

Cada push a `main` activa el workflow **Release**. Si la versión de `src-tauri/tauri.conf.json` tiene una etiqueta nueva, el flujo genera un instalador `.deb` para Linux x64 y un `.exe` NSIS para Windows x64. Publica ambos cuando terminan las dos compilaciones. Si la etiqueta ya existe, el flujo termina antes de compilar. También puedes ejecutar el workflow manualmente desde **Actions → Release → Run workflow** en `main`.

### Actualizar en Windows

Si tienes una versión anterior a 0.2.0, descarga el instalador .exe desde [Releases](https://github.com/AdalZayas/telemetry-downloader/releases/latest) y ejecútalo con la app cerrada, sobre la instalación existente. La app comprueba si hay una versión nueva al abrir en Windows. También puedes usar **Buscar actualización** en cualquier momento y elegir **Instalar** cuando haya una nueva versión. El pie de la ventana muestra la versión actual. La app comprueba la firma de Tauri antes de ejecutar el instalador. En Linux se actualiza instalando el .deb de la release.

El workflow de Windows requiere los secretos `TAURI_SIGNING_PRIVATE_KEY` (contenido de la clave privada del firmante de Tauri) y `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (su contraseña). Conserva ambas para publicar versiones compatibles con instalaciones existentes. La clave pública se incluye en `src-tauri/tauri.windows.conf.json`. GitHub proporciona `GITHUB_TOKEN` para publicar. La firma de Tauri protege el actualizador y Windows puede seguir mostrando SmartScreen si el instalador carece de un certificado Authenticode.
