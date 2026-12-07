# Simulab · Módulos de simulación y líneas de espera

Aplicación web para resolver analíticamente modelos de teoría de colas y
simulaciones de Monte Carlo, con gráficas interactivas y reportes PDF.
Toda la matemática se ejecuta **100 % en el navegador** (sin base de datos)
y el historial se guarda en `localStorage`.

## Módulos disponibles

| Módulo | Modelos | Archivo |
| --- | --- | --- |
| M/M/1 | M/M/1:(DG/∞/∞) y M/M/1:(DG/N/∞) | `frontend/index.html` |
| M/M/c | M/M/c:(DG/∞/∞) y M/M/c:(DG/N/∞) | `frontend/mmc.html` |
| Monte Carlo | Distribuciones Poisson y Exponencial | `frontend/montecarlo.html` |
| Restaurante | M/M/c en tiempo escalado (1 min = 1 h), vista de dron, cola con/sin límite | `frontend/restaurante.html` |

Cada módulo incluye:

- Cálculo de métricas: ρ, P₀, Ls, Lq, Ws, Wq, servidores activos e inactivos.
- Distribución de probabilidad `p(n)` y acumulada `F(n)` con Chart.js.
- Calculadora de probabilidades `P(X ≤ k)`, `P(X ≥ k)` y `P(a ≤ X ≤ b)`.
- Historial de cálculos guardado localmente en el navegador.
- Reporte PDF con cabecera, resultados, gráficas y tabla de distribución.
- Tema claro/oscuro.

## Requisitos

- Un navegador moderno (Chrome, Edge, Firefox o Safari).
- (Opcional) Python 3.10+ y Git para servir la carpeta o usar la API.

## Ejecución local

La forma más sencilla es servir la carpeta `frontend` como sitio estático:

```powershell
cd frontend
py -m http.server 5000
```

Abre `http://127.0.0.1:5000/inicio.html`.

También puedes iniciar el backend Flask (que sirve el frontend y conserva la
API REST por compatibilidad):

```powershell
python -m venv venv
.\venv\Scripts\Activate.ps1
pip install -r backend/requirements.txt
py backend/app.py
```

Abre `http://127.0.0.1:5000`. Las rutas antiguas
(`/modelos-de-colas`, `/modelos-de-colas/mmc`, `/simulacion-montecarlo` y
`/restaurante`) redirigen a los archivos `.html` correspondientes.

La guía paso a paso también está disponible en [`EJECUCION.md`](EJECUCION.md).

## Pruebas

Backend (Python):

```powershell
cd backend
py -m unittest discover -s tests -v
```

Motor local (Node.js, opcional):

```powershell
node --test "frontend/tests/*.test.js"
```

## Estructura

```text
backend/
  app.py             API REST y servidor Flask (compatibilidad)
  database.py        Persistencia SQLite (solo si se usa la API)
  queueing.py        Motor analítico M/M/1
  queueing_mmc.py    Motor analítico M/M/c
  montecarlo.py      Motor de simulación Monte Carlo
  tests/             Pruebas de modelos y API
frontend/
  inicio.html        Portada con los módulos
  index.html         Interfaz M/M/1
  mmc.html           Interfaz M/M/c
  montecarlo.html    Interfaz Monte Carlo
  restaurante.html   Interfaz Restaurante (vista de dron)
  local-engine.js    Motor de cálculo y persistencia 100 % local
  restaurante-engine.js   Motor de simulación discreta del restaurante
  restaurante-scene.js    Renderizado cenital (Canvas 2D)
  app.js / mmc.js / montecarlo.js / restaurante.js   Lógica de cada módulo
  styles.css         Estilos, temas, responsive e impresión
  vendor/            Bootstrap, Chart.js y jsPDF incluidos localmente
  tests/             Pruebas del motor local (Node.js)
```

## Notas

- Toda la matemática se ejecuta en el navegador mediante `local-engine.js`; el
  backend Flask queda como opción de compatibilidad y para las pruebas.
- El historial se guarda en `localStorage` (clave `simulab:local:<modulo>:v1`).
  Si una simulación es muy grande y excede la cuota, se conserva un resumen y la
  app lo indica.
- Los recursos del frontend están incluidos en `frontend/vendor`, por lo que la
  aplicación funciona sin conexión a internet.
