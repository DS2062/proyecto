/* ==========================================================================
   Simulab · Motor de Simulación Discreta y Monte Carlo — Escenario Restaurante
   ==========================================================================
   - Servidores: Mesas (c entre 4 y 20)
   - Entidades: Comensales (llegadas Poisson λ, servicio Exponencial μ)
   - Cola: Con límite (Kq >= 0, N = c + Kq) o Sin límite (∞)
   - Escala de tiempo: 1 minuto real = 1 hora simulada (60×)
   - Métricas: utilización, Wq, Ws, Lq, Ls, tabla de probabilidades n=0..k
     con precisión 1×10^-4, tiempos entre arribos, tiempos de servicio,
     λ_efectiva, λ_perdida, servidores activos/inactivos promedio.
   ========================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    const localEngine = require("./local-engine.js");
    module.exports = factory(localEngine);
  } else {
    root.RestauranteEngine = factory(root.SimulabLocal);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (SimulabLocal) {
  "use strict";

  const MIN_SERVIDORES = 4;
  const MAX_SERVIDORES = 20;
  const MAX_LIMITE_COLA = 500;
  const ESCALA_TIEMPO = 60; // 1 minuto real = 1 hora simulada => 1 s real = 1 min sim
  const LIMITE_U = 1e-12;

  const UNIDADES_TIEMPO = {
    hora: { etiqueta: "clientes/hora", nombreTiempo: "h", factorAMinutos: 60 },
    minuto: { etiqueta: "clientes/min", nombreTiempo: "min", factorAMinutos: 1 },
    segundo: { etiqueta: "clientes/seg", nombreTiempo: "s", factorAMinutos: 1 / 60 },
  };

  function crearPRNG(semilla) {
    if (SimulabLocal && typeof SimulabLocal.crearPRNG === "function") {
      return SimulabLocal.crearPRNG(semilla);
    }
    let estado = (Number(semilla) >>> 0) || 1;
    return function next() {
      estado = (estado + 0x6d2b79f5) >>> 0;
      let t = Math.imul(estado ^ (estado >>> 15), 1 | estado);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function uniformeAbierto(rng) {
    const u = rng();
    if (u < LIMITE_U) return LIMITE_U;
    if (u > 1 - LIMITE_U) return 1 - LIMITE_U;
    return u;
  }

  function fsum(arr) {
    if (SimulabLocal && typeof SimulabLocal.fsum === "function") {
      return SimulabLocal.fsum(arr);
    }
    let s = 0;
    let c = 0;
    for (let i = 0; i < arr.length; i += 1) {
      const y = arr[i] - c;
      const t = s + y;
      c = t - s - y;
      s = t;
    }
    return s;
  }

  function redondear(v, dec = 6) {
    const factor = 10 ** dec;
    const res = Math.round((Number(v) + Number.EPSILON) * factor) / factor;
    return Object.is(res, -0) || Math.abs(res) === 0 ? 0 : res;
  }

  function validarConfiguracion(entrada) {
    const errores = {};
    const c = Number(entrada?.c);
    if (!Number.isInteger(c) || c < MIN_SERVIDORES || c > MAX_SERVIDORES) {
      errores.c = `La cantidad de mesas (servidores) debe ser un entero entre ${MIN_SERVIDORES} y ${MAX_SERVIDORES}.`;
    }

    const tipoCola = String(entrada?.tipoCola || "infinita").toLowerCase();
    if (tipoCola !== "infinita" && tipoCola !== "finita") {
      errores.tipoCola = "Selecciona si la cola es sin límite o con límite.";
    }

    let limiteCola = null;
    if (tipoCola === "finita") {
      const kq = Number(entrada?.limiteCola);
      if (!Number.isInteger(kq) || kq < 0 || kq > MAX_LIMITE_COLA) {
        errores.limiteCola = `El límite de cola debe ser un entero entre 0 y ${MAX_LIMITE_COLA}.`;
      } else {
        limiteCola = kq;
      }
    }

    const unidadTiempo = UNIDADES_TIEMPO[entrada?.unidadTiempo]
      ? entrada.unidadTiempo
      : "hora";

    const lambda = Number(String(entrada?.lambda ?? "").replace(",", "."));
    if (!Number.isFinite(lambda) || lambda <= 0 || lambda > 1_000_000) {
      errores.lambda = "Ingresa una tasa de llegada λ mayor que 0.";
    }

    const mu = Number(String(entrada?.mu ?? "").replace(",", "."));
    if (!Number.isFinite(mu) || mu <= 0 || mu > 1_000_000) {
      errores.mu = "Ingresa una tasa de servicio μ mayor que 0.";
    }

    let semilla = null;
    if (entrada?.semilla !== undefined && entrada?.semilla !== null && String(entrada.semilla).trim() !== "") {
      const s = Number(entrada.semilla);
      if (!Number.isInteger(s)) {
        errores.semilla = "La semilla debe ser un número entero.";
      } else {
        semilla = s;
      }
    }

    if (Object.keys(errores).length > 0) {
      const primerCampo = Object.keys(errores)[0];
      const err = new Error(errores[primerCampo]);
      err.campo = primerCampo;
      err.errores = errores;
      throw err;
    }

    const semillaEfectiva =
      semilla !== null ? semilla : Math.floor(Math.random() * 2_147_483_647) + 1;

    const factor = UNIDADES_TIEMPO[unidadTiempo].factorAMinutos;
    const lambdaPorMinSim = lambda / factor;
    const muPorMinSim = mu / factor;
    const N = tipoCola === "finita" ? c + limiteCola : null;

    return {
      c,
      tipoCola,
      limiteCola,
      N,
      lambda,
      mu,
      unidadTiempo,
      unidadEtiqueta: UNIDADES_TIEMPO[unidadTiempo].etiqueta,
      nombreTiempo: UNIDADES_TIEMPO[unidadTiempo].nombreTiempo,
      factorAMinutos: factor,
      lambdaPorMinSim,
      muPorMinSim,
      semilla: semillaEfectiva,
      semillaSolicitada: semilla,
    };
  }

  function calcularTeoricoMMC(cfg) {
    if (!SimulabLocal || typeof SimulabLocal.calcularModeloMMC !== "function") {
      return null;
    }
    const rho = cfg.lambda / cfg.mu;
    const r = rho / cfg.c;
    if (cfg.tipoCola === "infinita" && r >= 1) {
      return {
        estable: false,
        rho: redondear(rho),
        rho_c: redondear(r),
        advertencia: `Sistema teóricamente inestable (ρ/c = ${redondear(r, 4)} ≥ 1): en cola sin límite el estado estacionario no converge, por lo que solo se reportan métricas simuladas.`,
      };
    }

    try {
      const payload =
        cfg.tipoCola === "finita"
          ? { modelo: "mmc_finito", lambda: cfg.lambda, mu: cfg.mu, c: cfg.c, N: cfg.N }
          : { modelo: "mmc_infinito", lambda: cfg.lambda, mu: cfg.mu, c: cfg.c, nMax: 500 };

      const res = SimulabLocal.calcularModeloMMC(payload);
      return {
        estable: true,
        ...res,
      };
    } catch {
      return null;
    }
  }

  class SimulacionRestaurante {
    constructor(entradaConfig) {
      this.config = validarConfiguracion(entradaConfig);
      this.teorico = calcularTeoricoMMC(this.config);
      this.rng = crearPRNG(this.config.semilla);

      // Estado del reloj (en minutos simulados: 1 seg real = 1 min simulado)
      this.simMin = 0;
      this.lastIntegralMin = 0;
      this.realSeconds = 0;
      this.detenida = false;
      this.pausada = false;

      // Servidores (c mesas)
      this.mesas = Array.from({ length: this.config.c }, (_, i) => ({
        id: i + 1,
        ocupada: false,
        clienteId: null,
        inicioMin: 0,
        finMin: 0,
        duracionMin: 0,
      }));

      // Cola FIFO
      this.cola = [];
      this.clientesEnSistema = new Map();
      this.ultimoClienteId = 0;

      // Contadores e integrales exactas
      this.totalLlegadas = 0;
      this.aceptados = 0;
      this.rechazados = 0;
      this.atendidos = 0;
      this.iniciadosServicio = 0;

      this.areaSistema = 0; // ∫ N_s(t) dt
      this.areaCola = 0; // ∫ N_q(t) dt
      this.areaServidoresActivos = 0; // ∫ B(t) dt
      this.duracionesEstado = new Map(); // n -> tiempo acumulado en estado n
      this.maxEstadoObservado = 0;

      // Muestras Monte Carlo
      this.tiemposEntreArribosMin = [];
      this.tiemposServicioMin = [];
      this.tiemposEsperaColaMin = []; // de quienes entraron a mesa
      this.tiemposSistemaMin = []; // de quienes salieron
      this.eventosClientes = []; // bitácora detallada de comensales
      this.serieTemporal = [{ tMin: 0, enSistema: 0, enCola: 0, ocupadas: 0 }];
      this.ultimoPuntoSerieMin = 0;

      // Eventos recientes para animaciones en el canvas (consumidos por la vista)
      this.notificacionesVisuales = [];

      // Primer arribo (Monte Carlo transformada inversa exponencial)
      this.proximoArribo = this._generarProximoArribo(0);
    }

    _generarProximoArribo(desdeMin) {
      const u = uniformeAbierto(this.rng);
      const dtMin = -Math.log(u) / this.config.lambdaPorMinSim;
      return {
        u,
        interarrivalMin: dtMin,
        tiempoMin: desdeMin + dtMin,
      };
    }

    _generarServicio() {
      const u = uniformeAbierto(this.rng);
      const dtMin = -Math.log(u) / this.config.muPorMinSim;
      return { u, serviceMin: dtMin };
    }

    _acumularIntegralesHasta(tiempoMin) {
      const dt = tiempoMin - this.lastIntegralMin;
      if (dt <= 0) return;

      const ocupadas = this._contarMesasOcupadas();
      const enCola = this.cola.length;
      const enSistema = ocupadas + enCola;

      this.areaSistema += enSistema * dt;
      this.areaCola += enCola * dt;
      this.areaServidoresActivos += ocupadas * dt;
      this.duracionesEstado.set(
        enSistema,
        (this.duracionesEstado.get(enSistema) || 0) + dt
      );
      if (enSistema > this.maxEstadoObservado) {
        this.maxEstadoObservado = enSistema;
      }
      this.lastIntegralMin = tiempoMin;
    }

    _contarMesasOcupadas() {
      let n = 0;
      for (let i = 0; i < this.mesas.length; i += 1) {
        if (this.mesas[i].ocupada) n += 1;
      }
      return n;
    }

    _proximaSalidaMesa() {
      let mejor = null;
      for (let i = 0; i < this.mesas.length; i += 1) {
        const m = this.mesas[i];
        if (m.ocupada && (mejor === null || m.finMin < mejor.finMin)) {
          mejor = m;
        }
      }
      return mejor;
    }

    _mesaLibre() {
      for (let i = 0; i < this.mesas.length; i += 1) {
        if (!this.mesas[i].ocupada) return this.mesas[i];
      }
      return null;
    }

    _procesarArribo(arribo) {
      const t = arribo.tiempoMin;
      this._acumularIntegralesHasta(t);

      this.ultimoClienteId += 1;
      const id = this.ultimoClienteId;
      this.totalLlegadas += 1;
      this.tiemposEntreArribosMin.push(arribo.interarrivalMin);

      const enSistemaActual = this._contarMesasOcupadas() + this.cola.length;
      const lleno =
        this.config.tipoCola === "finita" && enSistemaActual >= this.config.N;

      if (lleno) {
        this.rechazados += 1;
        const registro = {
          id,
          uArribo: arribo.u,
          tiempoEntreArribosMin: arribo.interarrivalMin,
          llegadaMin: t,
          uServicio: null,
          tiempoServicioMin: null,
          inicioServicioMin: null,
          salidaMin: t,
          esperaColaMin: 0,
          tiempoSistemaMin: 0,
          mesaId: null,
          estado: "rechazado",
        };
        this.eventosClientes.push(registro);
        this.notificacionesVisuales.push({ tipo: "rechazado", clienteId: id, t });
      } else {
        this.aceptados += 1;
        const srv = this._generarServicio();
        this.tiemposServicioMin.push(srv.serviceMin);
        const mesa = this._mesaLibre();

        if (mesa) {
          mesa.ocupada = true;
          mesa.clienteId = id;
          mesa.inicioMin = t;
          mesa.finMin = t + srv.serviceMin;
          mesa.duracionMin = srv.serviceMin;
          this.iniciadosServicio += 1;
          this.tiemposEsperaColaMin.push(0);

          const registro = {
            id,
            uArribo: arribo.u,
            tiempoEntreArribosMin: arribo.interarrivalMin,
            llegadaMin: t,
            uServicio: srv.u,
            tiempoServicioMin: srv.serviceMin,
            inicioServicioMin: t,
            salidaMin: null,
            esperaColaMin: 0,
            tiempoSistemaMin: null,
            mesaId: mesa.id,
            estado: "atendiendo",
          };
          this.clientesEnSistema.set(id, registro);
          this.eventosClientes.push(registro);
          this.notificacionesVisuales.push({
            tipo: "sentado",
            clienteId: id,
            mesaId: mesa.id,
            t,
          });
        } else {
          const registro = {
            id,
            uArribo: arribo.u,
            tiempoEntreArribosMin: arribo.interarrivalMin,
            llegadaMin: t,
            uServicio: srv.u,
            tiempoServicioMin: srv.serviceMin,
            inicioServicioMin: null,
            salidaMin: null,
            esperaColaMin: null,
            tiempoSistemaMin: null,
            mesaId: null,
            estado: "en_cola",
          };
          this.cola.push(registro);
          this.clientesEnSistema.set(id, registro);
          this.eventosClientes.push(registro);
          this.notificacionesVisuales.push({
            tipo: "cola",
            clienteId: id,
            posicionCola: this.cola.length,
            t,
          });
        }
      }

      this.proximoArribo = this._generarProximoArribo(t);
    }

    _procesarSalida(mesa) {
      const t = mesa.finMin;
      this._acumularIntegralesHasta(t);

      const cliente = this.clientesEnSistema.get(mesa.clienteId);
      if (cliente) {
        cliente.estado = "atendido";
        cliente.salidaMin = t;
        cliente.tiempoSistemaMin = t - cliente.llegadaMin;
        this.tiemposSistemaMin.push(cliente.tiempoSistemaMin);
        this.clientesEnSistema.delete(cliente.id);
        this.atendidos += 1;
        this.notificacionesVisuales.push({
          tipo: "salida",
          clienteId: cliente.id,
          mesaId: mesa.id,
          t,
        });
      }

      mesa.ocupada = false;
      mesa.clienteId = null;

      if (this.cola.length > 0) {
        const siguiente = this.cola.shift();
        const espera = Math.max(0, t - siguiente.llegadaMin);
        siguiente.estado = "atendiendo";
        siguiente.mesaId = mesa.id;
        siguiente.inicioServicioMin = t;
        siguiente.esperaColaMin = espera;

        mesa.ocupada = true;
        mesa.clienteId = siguiente.id;
        mesa.inicioMin = t;
        mesa.finMin = t + siguiente.tiempoServicioMin;
        mesa.duracionMin = siguiente.tiempoServicioMin;

        this.iniciadosServicio += 1;
        this.tiemposEsperaColaMin.push(espera);
        this.notificacionesVisuales.push({
          tipo: "sentado",
          clienteId: siguiente.id,
          mesaId: mesa.id,
          t,
        });
      }
    }

    avanzar(dtRealSeconds) {
      if (this.detenida || this.pausada) return;
      const dtSeg = Math.max(0, Number(dtRealSeconds) || 0);
      if (dtSeg <= 0) return;

      this.realSeconds += dtSeg;
      // Escala obligatoria: 1 min real (60s) = 1 h simulada (60 min sim) => 1s real = 1 min sim
      const objetivoSimMin = this.simMin + dtSeg;

      while (true) {
        const proxSalida = this._proximaSalidaMesa();
        const tArribo = this.proximoArribo.tiempoMin;
        const tSalida = proxSalida ? proxSalida.finMin : Infinity;
        const tSiguiente = Math.min(tArribo, tSalida);

        if (tSiguiente > objetivoSimMin) break;

        if (tArribo <= tSalida) {
          this._procesarArribo(this.proximoArribo);
        } else {
          this._procesarSalida(proxSalida);
        }

        if (tSiguiente - this.ultimoPuntoSerieMin >= 1.0) {
          this.ultimoPuntoSerieMin = tSiguiente;
          const ocupadas = this._contarMesasOcupadas();
          this.serieTemporal.push({
            tMin: redondear(tSiguiente, 3),
            enSistema: ocupadas + this.cola.length,
            enCola: this.cola.length,
            ocupadas,
          });
          if (this.serieTemporal.length > 600) {
            // Mantiene serie manejable sin perder tendencias
            this.serieTemporal = this.serieTemporal.filter((_, idx) => idx % 2 === 0 || idx === this.serieTemporal.length - 1);
          }
        }
      }

      this._acumularIntegralesHasta(objetivoSimMin);
      this.simMin = objetivoSimMin;

      if (this.simMin - this.ultimoPuntoSerieMin >= 1.0) {
        this.ultimoPuntoSerieMin = this.simMin;
        const ocupadas = this._contarMesasOcupadas();
        this.serieTemporal.push({
          tMin: redondear(this.simMin, 3),
          enSistema: ocupadas + this.cola.length,
          enCola: this.cola.length,
          ocupadas,
        });
      }
    }

    consumirNotificaciones() {
      const copia = this.notificacionesVisuales.slice();
      this.notificacionesVisuales.length = 0;
      return copia;
    }

    detener() {
      this._acumularIntegralesHasta(this.simMin);
      this.detenida = true;
      this.pausada = false;
      const ocupadas = this._contarMesasOcupadas();
      this.serieTemporal.push({
        tMin: redondear(this.simMin, 3),
        enSistema: ocupadas + this.cola.length,
        enCola: this.cola.length,
        ocupadas,
      });
      return this.generarReporte();
    }

    estadoActual() {
      const ocupadas = this._contarMesasOcupadas();
      return {
        simMin: this.simMin,
        realSeconds: this.realSeconds,
        mesas: this.mesas.map((m) => ({
          ...m,
          progreso:
            m.ocupada && m.duracionMin > 0
              ? Math.max(0, Math.min(1, (this.simMin - m.inicioMin) / m.duracionMin))
              : 0,
        })),
        enCola: this.cola.length,
        colaIds: this.cola.map((c) => c.id),
        enSistema: ocupadas + this.cola.length,
        ocupadas,
        libres: this.config.c - ocupadas,
        totalLlegadas: this.totalLlegadas,
        aceptados: this.aceptados,
        rechazados: this.rechazados,
        atendidos: this.atendidos,
      };
    }

    _estadisticasMuestra(valoresMin, mediaTeoricaUnidad) {
      const factor = this.config.factorAMinutos;
      const valoresUnidad = valoresMin.map((v) => v / factor);
      const n = valoresUnidad.length;
      if (n === 0) {
        return {
          n: 0,
          mediaSim: 0,
          mediaMin: 0,
          mediaTeorica: redondear(mediaTeoricaUnidad),
          desvSim: 0,
          min: 0,
          max: 0,
          errorRelPct: 0,
        };
      }
      const media = fsum(valoresUnidad) / n;
      const sumSq = fsum(valoresUnidad.map((x) => (x - media) ** 2));
      const desv = Math.sqrt(Math.max(0, n > 1 ? sumSq / (n - 1) : 0));
      let minV = Infinity;
      let maxV = -Infinity;
      for (let i = 0; i < n; i += 1) {
        if (valoresUnidad[i] < minV) minV = valoresUnidad[i];
        if (valoresUnidad[i] > maxV) maxV = valoresUnidad[i];
      }
      const errRel =
        mediaTeoricaUnidad > 0
          ? (Math.abs(media - mediaTeoricaUnidad) / mediaTeoricaUnidad) * 100
          : 0;
      return {
        n,
        mediaSim: redondear(media),
        mediaMin: redondear(media * factor),
        mediaTeorica: redondear(mediaTeoricaUnidad),
        desvSim: redondear(desv),
        min: redondear(minV),
        max: redondear(maxV),
        errorRelPct: redondear(errRel, 4),
      };
    }

    _construirTablaProbabilidades(T) {
      const teo = this.teorico && this.teorico.estable ? this.teorico : null;
      const mapaTeo = new Map();
      if (teo && Array.isArray(teo.distribucion)) {
        for (const fila of teo.distribucion) {
          mapaTeo.set(fila.n, fila);
        }
      }

      let kLimite;
      if (this.config.tipoCola === "finita") {
        kLimite = this.config.N;
      } else {
        let kTeo = 0;
        if (teo && Array.isArray(teo.distribucion)) {
          for (const fila of teo.distribucion) {
            kTeo = fila.n;
            if (1 - fila.acumulada < 1e-4 && fila.p < 5e-5 && fila.n >= this.config.c) {
              break;
            }
          }
        }
        kLimite = Math.max(this.maxEstadoObservado, kTeo, this.config.c);
        kLimite = Math.min(kLimite, 500);
      }

      const tabla = [];
      let acumSim = 0;
      let acumTeo = 0;
      for (let n = 0; n <= kLimite; n += 1) {
        const dur = this.duracionesEstado.get(n) || 0;
        const pSim = T > 0 ? dur / T : n === 0 ? 1 : 0;
        acumSim = Math.min(1, acumSim + pSim);

        let pTeo = null;
        let fTeo = null;
        if (teo) {
          const f = mapaTeo.get(n);
          if (f) {
            pTeo = f.p;
            fTeo = f.acumulada;
            acumTeo = f.acumulada;
          } else {
            pTeo = 0;
            fTeo = acumTeo;
          }
        }

        tabla.push({
          n,
          tiempoMin: redondear(dur, 4),
          pSim: Number(pSim.toFixed(4)),
          acumSim: Number(acumSim.toFixed(4)),
          pTeo: pTeo !== null ? Number(Number(pTeo).toFixed(4)) : null,
          acumTeo: fTeo !== null ? Number(Number(fTeo).toFixed(4)) : null,
        });
      }

      return { k: kLimite, filas: tabla };
    }

    generarReporte() {
      const T = Math.max(this.simMin, 1e-9);
      const factor = this.config.factorAMinutos;
      const T_unidad = T / factor;

      const servidoresActivos = Math.max(
        0,
        Math.min(this.config.c, this.areaServidoresActivos / T)
      );
      const servidoresInactivos = Math.max(0, this.config.c - servidoresActivos);
      const factorUtilizacion = servidoresActivos / this.config.c;

      const ls = this.areaSistema / T;
      const lq = this.areaCola / T;

      const lambdaEfectiva = this.aceptados / T_unidad;
      const lambdaPerdida = this.rechazados / T_unidad;

      // Wq y Ws muestrales + Little's Law (consistencia)
      const wqMuestralMin =
        this.tiemposEsperaColaMin.length > 0
          ? fsum(this.tiemposEsperaColaMin) / this.tiemposEsperaColaMin.length
          : 0;
      const wsMuestralMin =
        this.tiemposSistemaMin.length > 0
          ? fsum(this.tiemposSistemaMin) / this.tiemposSistemaMin.length
          : 0;

      const wqLittleUnidad = lambdaEfectiva > 1e-12 ? lq / lambdaEfectiva : 0;
      const wsLittleUnidad = lambdaEfectiva > 1e-12 ? ls / lambdaEfectiva : 0;

      const wqUnidad =
        this.tiemposEsperaColaMin.length > 0
          ? wqMuestralMin / factor
          : wqLittleUnidad;
      const wsUnidad =
        this.tiemposSistemaMin.length > 0
          ? wsMuestralMin / factor
          : wsLittleUnidad;

      const statsArribos = this._estadisticasMuestra(
        this.tiemposEntreArribosMin,
        1 / this.config.lambda
      );
      const statsServicio = this._estadisticasMuestra(
        this.tiemposServicioMin,
        1 / this.config.mu
      );

      const { k, filas: tablaProbabilidades } = this._construirTablaProbabilidades(T);
      const p0Sim = tablaProbabilidades[0] ? tablaProbabilidades[0].pSim : 0;
      const pNSim =
        this.config.tipoCola === "finita" && tablaProbabilidades[this.config.N]
          ? tablaProbabilidades[this.config.N].pSim
          : 0;

      const eventosFormateados = this.eventosClientes.map((ev) => ({
        id: ev.id,
        uArribo: redondear(ev.uArribo, 6),
        tiempoEntreArribosUnidad: redondear(ev.tiempoEntreArribosMin / factor, 6),
        tiempoEntreArribosMin: redondear(ev.tiempoEntreArribosMin, 4),
        llegadaMin: redondear(ev.llegadaMin, 4),
        uServicio: ev.uServicio !== null ? redondear(ev.uServicio, 6) : null,
        tiempoServicioUnidad:
          ev.tiempoServicioMin !== null ? redondear(ev.tiempoServicioMin / factor, 6) : null,
        tiempoServicioMin:
          ev.tiempoServicioMin !== null ? redondear(ev.tiempoServicioMin, 4) : null,
        esperaColaUnidad:
          ev.esperaColaMin !== null ? redondear(ev.esperaColaMin / factor, 6) : null,
        esperaColaMin:
          ev.esperaColaMin !== null ? redondear(ev.esperaColaMin, 4) : null,
        tiempoSistemaUnidad:
          ev.tiempoSistemaMin !== null ? redondear(ev.tiempoSistemaMin / factor, 6) : null,
        tiempoSistemaMin:
          ev.tiempoSistemaMin !== null ? redondear(ev.tiempoSistemaMin, 4) : null,
        salidaMin: ev.salidaMin !== null ? redondear(ev.salidaMin, 4) : null,
        mesaId: ev.mesaId,
        estado: ev.estado,
      }));

      const teoRes =
        this.teorico && this.teorico.estable ? this.teorico.resultados : null;

      return {
        timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
        escenario: "Restaurante",
        configuracion: {
          ...this.config,
          modeloEtiqueta:
            this.config.tipoCola === "finita"
              ? `M/M/${this.config.c}:(DG/${this.config.N}/∞)`
              : `M/M/${this.config.c}:(DG/∞/∞)`,
        },
        duracion: {
          realSeconds: redondear(this.realSeconds, 2),
          simMin: redondear(this.simMin, 3),
          simHoras: redondear(this.simMin / 60, 4),
          simUnidad: redondear(T_unidad, 4),
        },
        conteo: {
          totalLlegadas: this.totalLlegadas,
          aceptados: this.aceptados,
          rechazados: this.rechazados,
          atendidos: this.atendidos,
          enColaAlDetener: this.cola.length,
          enServicioAlDetener: this._contarMesasOcupadas(),
        },
        metricas: {
          utilizacion: redondear(factorUtilizacion, 6),
          rhoSim: redondear(servidoresActivos, 6),
          p0: Number(p0Sim.toFixed(4)),
          pN: Number(pNSim.toFixed(4)),
          Lq: redondear(lq, 6),
          Ls: redondear(ls, 6),
          Wq: redondear(wqUnidad, 6),
          Ws: redondear(wsUnidad, 6),
          WqMin: redondear(wqUnidad * factor, 4),
          WsMin: redondear(wsUnidad * factor, 4),
          WqLittle: redondear(wqLittleUnidad, 6),
          WsLittle: redondear(wsLittleUnidad, 6),
          lambdaEfectiva: redondear(lambdaEfectiva, 6),
          lambdaPerdida: redondear(lambdaPerdida, 6),
          servidoresActivos: redondear(servidoresActivos, 6),
          servidoresInactivos: redondear(servidoresInactivos, 6),
        },
        teorico: teoRes
          ? {
              estable: true,
              utilizacion: teoRes.utilizacion,
              rho: teoRes.rho,
              rho_c: teoRes.rho_c,
              p0: Number(Number(teoRes.p0).toFixed(4)),
              pN: Number(Number(teoRes.pN).toFixed(4)),
              Lq: teoRes.Lq,
              Ls: teoRes.Ls,
              Wq: teoRes.Wq,
              Ws: teoRes.Ws,
              WqMin: redondear(teoRes.Wq * factor, 4),
              WsMin: redondear(teoRes.Ws * factor, 4),
              lambdaEfectiva: teoRes.lambda_efectiva,
              lambdaPerdida: teoRes.lambda_perdida,
              servidoresActivos: teoRes.servidores_activos,
              servidoresInactivos: teoRes.servidores_inactivos,
            }
          : {
              estable: false,
              advertencia: this.teorico?.advertencia || null,
            },
        tiemposAleatorios: {
          entreArribos: statsArribos,
          servicio: statsServicio,
        },
        probabilidades: {
          precision: "1e-4",
          k,
          filas: tablaProbabilidades,
        },
        serieTemporal: this.serieTemporal.slice(),
        eventos: eventosFormateados,
      };
    }
  }

  return {
    MIN_SERVIDORES,
    MAX_SERVIDORES,
    MAX_LIMITE_COLA,
    ESCALA_TIEMPO,
    UNIDADES_TIEMPO,
    validarConfiguracion,
    calcularTeoricoMMC,
    SimulacionRestaurante,
  };
});
