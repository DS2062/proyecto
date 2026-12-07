# Cómo ejecutar Simulab

Guía rápida para poner en marcha el proyecto después de clonar el repositorio.

## 1. Requisitos

- Un navegador moderno (Chrome, Edge, Firefox o Safari).
- Python 3.10 o superior (solo para servir la carpeta o usar la API).
- Git.

## 2. Clonar el repositorio

```bash
git clone <URL_DEL_REPOSITORIO>
cd proyecto
```

## 3. Iniciar el servidor

La aplicación es **100 % local**: no necesita base de datos ni backend.

### Opción A — Servidor estático (recomendada)

```powershell
cd frontend
py -m http.server 5000
```

Abre `http://127.0.0.1:5000/inicio.html`.

### Opción B — Backend Flask (opcional)

Crea y activa un entorno virtual e instala las dependencias:

```powershell
python -m venv venv
.\venv\Scripts\Activate.ps1
pip install -r backend/requirements.txt
```

Inicia el servidor:

```powershell
py backend/app.py
```

El servidor queda disponible en `http://127.0.0.1:5000`. Las rutas «bonitas»
(`/modelos-de-colas`, `/modelos-de-colas/mmc`, `/simulacion-montecarlo` y
`/restaurante`) redirigen a los archivos `.html` correspondientes.

## 4. Abrir los módulos

- Inicio: `http://127.0.0.1:5000/inicio.html`
- M/M/1 (un servidor): `http://127.0.0.1:5000/index.html`
- M/M/c (varios servidores): `http://127.0.0.1:5000/mmc.html`
- Monte Carlo: `http://127.0.0.1:5000/montecarlo.html`
- Restaurante (vista de dron): `http://127.0.0.1:5000/restaurante.html`

Detén el servidor con `Ctrl + C`.

## 5. Ejecutar las pruebas

Backend (Python):

```powershell
cd backend
py -X utf8 -m unittest discover -s tests -v
```

Motor local (Node.js):

```powershell
node --test "frontend/tests/*.test.js"
```

## Notas

- El historial se guarda en `localStorage` del navegador (no se usa SQLite
  salvo que utilices la API de Flask).
- No se necesita conexión a internet: Bootstrap, Chart.js y jsPDF están
  incluidos en `frontend/vendor`.
- Si el navegador muestra datos antiguos, recarga con `Ctrl + F5`.
