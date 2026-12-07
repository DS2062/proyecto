/* ==========================================================================
   Simulab · Motor matemático y persistencia 100% local (sin base de datos)
   ==========================================================================
   Reemplaza las llamadas al servidor y a SQLite por cálculos locales exactos
   en JavaScript y almacenamiento en localStorage (con respaldo en memoria).
   ========================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.SimulabLocal = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  /* ------------------------------------------------------------------------
     Utilidades numéricas y validación
     ------------------------------------------------------------------------ */

  const MAX_TASA = 1_000_000_000;
  const MAX_N = 10_000;
  const MAX_NMAX = 10_000;
  const MAX_C = 500;
  const MAX_INDICE_PROBABILIDAD = 1_000_000_000;
  const TOLERANCIA_RHO_UNO = 1e-12;
  const UMBRAL_CORTE_ACUMULADA = 1.0 - 5e-5;

  const MODELO_INFINITO = "mm1_infinito";
  const MODELO_FINITO = "mm1_finito";
  const MODELO_MMC_INFINITO = "mmc_infinito";
  const MODELO_MMC_FINITO = "mmc_finito";

  const MODELOS = {
    [MODELO_INFINITO]: {
      etiqueta: "M/M/1:(DG/∞/∞)",
      descripcion: "Un servidor, cola ilimitada, disciplina general.",
    },
    [MODELO_FINITO]: {
      etiqueta: "M/M/1:(DG/N/∞)",
      descripcion: "Un servidor, capacidad máxima N en el sistema.",
    },
  };

  const MODELOS_MMC = {
    [MODELO_MMC_INFINITO]: {
      etiqueta: "M/M/c:(DG/∞/∞)",
      descripcion: "Varios servidores en paralelo y cola ilimitada.",
    },
    [MODELO_MMC_FINITO]: {
      etiqueta: "M/M/c:(DG/N/∞)",
      descripcion: "Varios servidores y capacidad máxima N en el sistema.",
    },
  };

  class ErrorValidacionLocal extends Error {
    constructor(mensaje, campo = null, estado = 400) {
      super(mensaje);
      this.name = "ErrorValidacionLocal";
      this.mensaje = mensaje;
      this.campo = campo;
      this.estado = estado;
    }
  }

  function redondear(valor, decimales = 6) {
    const factor = 10 ** decimales;
    const res = Math.round((Number(valor) + Number.EPSILON) * factor) / factor;
    return Object.is(res, -0) || Math.abs(res) === 0 ? 0 : res;
  }

  function recortarProb(valor) {
    if (!Number.isFinite(valor)) return 0;
    if (valor <= 0) return 0;
    if (valor >= 1) return 1;
    return valor;
  }

  function fsum(valores) {
    // Suma compensada de Kahan para mayor precisión en coma flotante.
    let suma = 0;
    let c = 0;
    for (let i = 0; i < valores.length; i += 1) {
      const y = valores[i] - c;
      const t = suma + y;
      c = t - suma - y;
      suma = t;
    }
    return suma;
  }

  // Aproximación de Lanczos para ln(Gamma(z)), z > 0 (precisión ~15 dígitos).
  const LANCZOS_COEF = [
    676.5203681218851,
    -1259.1392167224028,
    771.3234287776531,
    -176.6150291621406,
    12.507343278686905,
    -0.13857109526572012,
    9.984369578019572e-6,
    1.5056327351493116e-7,
  ];

  function lgamma(z) {
    if (z <= 0) return Infinity;
    if (z === 1 || z === 2) return 0;
    if (z < 0.5) {
      return Math.log(Math.PI / Math.sin(Math.PI * z)) - lgamma(1 - z);
    }
    const zz = z - 1;
    let x = 0.9999999999998099;
    for (let i = 0; i < LANCZOS_COEF.length; i += 1) {
      x += LANCZOS_COEF[i] / (zz + i + 1);
    }
    const t = zz + LANCZOS_COEF.length - 0.5;
    return (
      0.5 * Math.log(2 * Math.PI) +
      (zz + 0.5) * Math.log(t) -
      t +
      Math.log(x)
    );
  }

  function logSumaExp(valores) {
    let maximo = -Infinity;
    for (let i = 0; i < valores.length; i += 1) {
      if (valores[i] > maximo) maximo = valores[i];
    }
    if (!Number.isFinite(maximo)) {
      throw new ErrorValidacionLocal(
        "Los parámetros producen un valor fuera del rango numérico representable."
      );
    }
    const exps = new Array(valores.length);
    for (let i = 0; i < valores.length; i += 1) {
      exps[i] = Math.exp(valores[i] - maximo);
    }
    return maximo + Math.log(fsum(exps));
  }

  function formatoVisible(valor) {
    return Number(valor).toLocaleString("en-US", { maximumFractionDigits: 6 });
  }

  function aFlotante(valor, campo, etiqueta) {
    if (typeof valor === "boolean" || valor === null || valor === undefined) {
      throw new ErrorValidacionLocal(
        `${etiqueta} es obligatorio y debe ser numérico.`,
        campo
      );
    }
    let numero;
    if (typeof valor === "number") {
      numero = valor;
    } else if (typeof valor === "string" && valor.trim()) {
      numero = Number(valor.trim().replace(",", "."));
    } else {
      throw new ErrorValidacionLocal(
        `${etiqueta} debe ser un número válido.`,
        campo
      );
    }
    if (!Number.isFinite(numero)) {
      throw new ErrorValidacionLocal(
        `${etiqueta} debe ser un número finito.`,
        campo
      );
    }
    if (numero <= 0) {
      throw new ErrorValidacionLocal(
        `${etiqueta} debe ser mayor que 0.`,
        campo
      );
    }
    if (numero > MAX_TASA) {
      throw new ErrorValidacionLocal(
        `${etiqueta} debe ser menor o igual a ${MAX_TASA.toLocaleString("en-US")}.`,
        campo
      );
    }
    return numero;
  }

  function aEntero(valor, campo, etiqueta, minimo, maximo, obligatorio = true) {
    if (valor === null || valor === undefined || valor === "") {
      if (!obligatorio) return null;
      throw new ErrorValidacionLocal(`${etiqueta} es obligatorio.`, campo);
    }
    if (typeof valor === "boolean") {
      throw new ErrorValidacionLocal(
        `${etiqueta} debe ser un número entero.`,
        campo
      );
    }
    let numero;
    if (typeof valor === "number") {
      if (!Number.isInteger(valor)) {
        throw new ErrorValidacionLocal(
          `${etiqueta} debe ser un número entero.`,
          campo
        );
      }
      numero = valor;
    } else if (typeof valor === "string" && valor.trim()) {
      const txt = valor.trim();
      if (!/^[+-]?\d+$/.test(txt)) {
        throw new ErrorValidacionLocal(
          `${etiqueta} debe ser un número entero.`,
          campo
        );
      }
      numero = Number(txt);
    } else {
      throw new ErrorValidacionLocal(
        `${etiqueta} debe ser un número entero.`,
        campo
      );
    }
    if (!Number.isSafeInteger(numero) || numero < minimo || numero > maximo) {
      throw new ErrorValidacionLocal(
        `${etiqueta} debe estar entre ${minimo.toLocaleString("en-US")} y ${maximo.toLocaleString("en-US")}.`,
        campo
      );
    }
    return numero;
  }

  function verificarResultados(resultados) {
    for (const [nombre, valor] of Object.entries(resultados)) {
      if (!Number.isFinite(Number(valor))) {
        throw new ErrorValidacionLocal(
          `El resultado ${nombre} no es representable con estos parámetros.`
        );
      }
    }
  }

  /* ------------------------------------------------------------------------
     Módulo 1 · M/M/1
     ------------------------------------------------------------------------ */

  function normalizarModeloMM1(valor) {
    if (typeof valor !== "string" || !valor.trim()) {
      throw new ErrorValidacionLocal("Selecciona un modelo de cola válido.", "modelo");
    }
    const norm = valor.trim().toLowerCase().replace(/\s+/g, "");
    if (
      norm === MODELO_INFINITO ||
      norm === "infinito" ||
      norm === "m/m/1:(dg/∞/∞)" ||
      norm === "m/m/1:(dg/inf/inf)" ||
      norm === "m/m/1(dg/∞/∞)" ||
      norm === "m/m/1infinito"
    ) {
      return MODELO_INFINITO;
    }
    if (
      norm === MODELO_FINITO ||
      norm === "finito" ||
      norm === "m/m/1:(dg/n/∞)" ||
      norm === "m/m/1:(dg/n/inf)" ||
      norm === "m/m/1(dg/n/∞)" ||
      norm === "m/m/1finito"
    ) {
      return MODELO_FINITO;
    }
    throw new ErrorValidacionLocal(
      "Modelo no reconocido. Usa mm1_infinito o mm1_finito.",
      "modelo"
    );
  }

  function probabilidadesFinitasExtremoMM1(rho, n) {
    if (Math.abs(rho - 1.0) <= TOLERANCIA_RHO_UNO) {
      return [1.0 / (n + 1), n / (n + 1)];
    }
    const logRho = Math.log(rho);
    let pN;
    let noBloqueo;
    if (rho < 1.0) {
      const factor = Math.exp(n * logRho);
      const denom = -Math.expm1((n + 1) * logRho);
      noBloqueo = -Math.expm1(n * logRho) / denom;
      pN = recortarProb(((1.0 - rho) * factor) / denom);
    } else {
      const denom = -Math.expm1(-(n + 1) * logRho);
      pN = recortarProb(-Math.expm1(-logRho) / denom);
      noBloqueo = recortarProb(
        (1.0 / rho - Math.exp(-(n + 1) * logRho)) / denom
      );
    }
    if (!Number.isFinite(noBloqueo) || noBloqueo <= 0) {
      throw new ErrorValidacionLocal(
        "No fue posible calcular la probabilidad de bloqueo con estos parámetros."
      );
    }
    return [pN, recortarProb(noBloqueo)];
  }

  function mm1Infinito(lam, mu, nMax) {
    const rho = lam / mu;
    if (!Number.isFinite(rho)) {
      throw new ErrorValidacionLocal(
        "La relación ρ = λ/μ está fuera del rango numérico representable."
      );
    }
    if (rho >= 1.0) {
      throw new ErrorValidacionLocal(
        `Para el modelo sin límite se requiere λ < μ (ρ < 1). Con estos valores ρ = ${formatoVisible(rho)}.`,
        "lambda"
      );
    }
    const p0 = 1.0 - rho;
    const ls = rho / (1.0 - rho);
    const lq = (rho * rho) / (1.0 - rho);
    const ws = ls / lam;
    const wq = lq / lam;

    const distribucion = [];
    let acumulada = 0.0;
    let probN = p0;
    for (let n = 0; n <= nMax; n += 1) {
      const p = recortarProb(probN);
      acumulada = recortarProb(acumulada + p);
      distribucion.push({
        n,
        p: redondear(p),
        acumulada: redondear(acumulada),
      });
      if (acumulada >= UMBRAL_CORTE_ACUMULADA) break;
      probN *= rho;
    }

    const resultados = {
      rho: redondear(rho),
      p0: redondear(p0),
      Ls: redondear(ls),
      Lq: redondear(lq),
      Ws: redondear(ws),
      Wq: redondear(wq),
      lambda_efectiva: redondear(lam),
      lambda_perdida: 0.0,
      pN: 0.0,
      utilizacion: redondear(rho),
    };
    verificarResultados(resultados);

    const advertencias = [];
    if (rho > 0.9999) {
      advertencias.push(
        "ρ está muy cerca de 1; las métricas de espera crecen rápidamente y son sensibles a pequeños cambios en λ o μ."
      );
    }

    return {
      modelo: MODELO_INFINITO,
      modelo_etiqueta: MODELOS[MODELO_INFINITO].etiqueta,
      parametros: { lambda: lam, mu, N: null, nMax },
      resultados,
      distribucion,
      total_filas: distribucion.length,
      advertencias,
    };
  }

  function probabilidadesFinitasMM1(rho, n) {
    if (Math.abs(rho - 1.0) <= TOLERANCIA_RHO_UNO) {
      return new Array(n + 1).fill(1.0 / (n + 1));
    }
    const logRho = Math.log(rho);
    const logPesos = new Array(n + 1);
    let maxLog = -Infinity;
    for (let i = 0; i <= n; i += 1) {
      const v = i * logRho;
      logPesos[i] = v;
      if (v > maxLog) maxLog = v;
    }
    const pesos = logPesos.map((v) => Math.exp(v - maxLog));
    const suma = fsum(pesos);
    return pesos.map((w) => w / suma);
  }

  function mm1Finito(lam, mu, n) {
    const rho = lam / mu;
    if (!Number.isFinite(rho)) {
      throw new ErrorValidacionLocal(
        "La relación ρ = λ/μ está fuera del rango numérico representable."
      );
    }
    const cercaDeUno = Math.abs(rho - 1.0) <= TOLERANCIA_RHO_UNO;
    let probabilidades;
    let p0;
    let ls;
    if (cercaDeUno) {
      p0 = 1.0 / (n + 1);
      probabilidades = new Array(n + 1).fill(p0);
      ls = n / 2.0;
    } else {
      probabilidades = probabilidadesFinitasMM1(rho, n);
      p0 = probabilidades[0];
      ls = fsum(probabilidades.map((p, idx) => idx * p));
    }

    p0 = recortarProb(p0);
    const [pn, noBloqueo] = probabilidadesFinitasExtremoMM1(rho, n);
    const lambdaEf = lam * noBloqueo;
    const lambdaPerd = lam * pn;
    if (lambdaEf <= 0 || !Number.isFinite(lambdaEf)) {
      throw new ErrorValidacionLocal(
        "La tasa efectiva de llegada resultó no representable. Revisa los valores de λ, μ y N."
      );
    }
    const lq = Math.max(0.0, ls - (1.0 - p0));
    const ws = ls / lambdaEf;
    const wq = lq / lambdaEf;

    const distribucion = [];
    let acumulada = 0.0;
    for (let i = 0; i < probabilidades.length; i += 1) {
      const p = recortarProb(probabilidades[i]);
      acumulada = recortarProb(acumulada + p);
      if (i === n && Math.abs(acumulada - 1.0) < 1e-9) acumulada = 1.0;
      distribucion.push({
        n: i,
        p: redondear(p),
        acumulada: redondear(acumulada),
      });
      if (acumulada >= UMBRAL_CORTE_ACUMULADA) break;
    }

    const resultados = {
      rho: redondear(rho),
      p0: redondear(p0),
      Ls: redondear(ls),
      Lq: redondear(lq),
      Ws: redondear(ws),
      Wq: redondear(wq),
      lambda_efectiva: redondear(lambdaEf),
      lambda_perdida: redondear(lambdaPerd),
      pN: redondear(pn),
      utilizacion: redondear(1.0 - p0),
    };
    verificarResultados(resultados);

    const advertencias = [];
    if (cercaDeUno) {
      advertencias.push("Se aplicaron las fórmulas especiales del caso ρ = 1.");
    }

    return {
      modelo: MODELO_FINITO,
      modelo_etiqueta: MODELOS[MODELO_FINITO].etiqueta,
      parametros: { lambda: lam, mu, N: n, nMax: null },
      resultados,
      distribucion,
      total_filas: distribucion.length,
      advertencias,
    };
  }

  function calcularModeloMM1(datos) {
    if (!datos || typeof datos !== "object") {
      throw new ErrorValidacionLocal("El cuerpo de la solicitud debe ser un objeto JSON.");
    }
    const modelo = normalizarModeloMM1(datos.modelo);
    const lam = aFlotante(datos.lambda, "lambda", "λ (lambda)");
    const mu = aFlotante(datos.mu, "mu", "μ (mu)");
    if (modelo === MODELO_INFINITO) {
      const nMax = aEntero(
        datos.nMax === undefined ? 50 : datos.nMax,
        "nMax",
        "nMax (corte de tabla)",
        1,
        MAX_NMAX,
        false
      );
      return mm1Infinito(lam, mu, nMax || 50);
    }
    const n = aEntero(datos.N, "N", "N (capacidad del sistema)", 1, MAX_N);
    return mm1Finito(lam, mu, n || 1);
  }

  function calcularProbabilidadMM1(datos) {
    const modelo = normalizarModeloMM1(datos.modelo);
    const lam = aFlotante(datos.lambda, "lambda", "λ (lambda)");
    const mu = aFlotante(datos.mu, "mu", "μ (mu)");
    const rho = lam / mu;
    if (!Number.isFinite(rho)) {
      throw new ErrorValidacionLocal("La relación ρ = λ/μ está fuera del rango numérico representable.");
    }
    const tipo = datos.tipo;
    if (!["menor_igual", "mayor_igual", "rango"].includes(tipo)) {
      throw new ErrorValidacionLocal("El tipo debe ser menor_igual, mayor_igual o rango.", "tipo");
    }
    let nFinito = null;
    let limite;
    if (modelo === MODELO_INFINITO) {
      if (rho >= 1.0) {
        throw new ErrorValidacionLocal(
          `Para calcular probabilidades en el modelo sin límite se requiere λ < μ (ρ < 1). Con estos valores ρ = ${formatoVisible(rho)}.`,
          "lambda"
        );
      }
      limite = MAX_INDICE_PROBABILIDAD;
    } else {
      nFinito = aEntero(datos.N, "N", "N (capacidad del sistema)", 1, MAX_N);
      limite = nFinito;
    }

    let k = null;
    let a = null;
    let b = null;
    let entradas;
    if (tipo === "menor_igual" || tipo === "mayor_igual") {
      k = aEntero(datos.k, "k", "k", 0, limite);
      entradas = { k };
    } else {
      a = aEntero(datos.a, "a", "a", 0, limite);
      b = aEntero(datos.b, "b", "b", 0, limite);
      if (a > b) {
        throw new ErrorValidacionLocal("El límite inferior a debe ser menor o igual que b.", "a");
      }
      entradas = { a, b };
    }

    let probabilidad;
    if (modelo === MODELO_INFINITO) {
      const cdfInf = (val) => {
        if (val < 0) return 0.0;
        if (val >= MAX_INDICE_PROBABILIDAD) return 1.0;
        return recortarProb(-Math.expm1((val + 1) * Math.log(rho)));
      };
      if (tipo === "menor_igual") probabilidad = cdfInf(k);
      else if (tipo === "mayor_igual") {
        probabilidad = k <= 0 ? 1.0 : k > MAX_INDICE_PROBABILIDAD ? 0.0 : recortarProb(Math.exp(k * Math.log(rho)));
      } else {
        probabilidad =
          a === 0
            ? cdfInf(b)
            : recortarProb(
                Math.exp(a * Math.log(rho)) * (-Math.expm1((b - a + 1) * Math.log(rho)))
              );
      }
    } else {
      const probs = probabilidadesFinitasMM1(rho, nFinito);
      if (tipo === "menor_igual") probabilidad = recortarProb(fsum(probs.slice(0, k + 1)));
      else if (tipo === "mayor_igual") probabilidad = recortarProb(fsum(probs.slice(k)));
      else probabilidad = recortarProb(fsum(probs.slice(a, b + 1)));
    }

    const descripcion =
      tipo === "menor_igual"
        ? `P(X ≤ ${k})`
        : tipo === "mayor_igual"
          ? `P(X ≥ ${k})`
          : `P(${a} ≤ X ≤ ${b})`;

    return {
      modelo,
      modelo_etiqueta: MODELOS[modelo].etiqueta,
      parametros: { lambda: lam, mu, N: nFinito },
      tipo,
      entradas,
      descripcion,
      probabilidad: redondear(probabilidad),
    };
  }

  /* ------------------------------------------------------------------------
     Módulo 2 · M/M/c
     ------------------------------------------------------------------------ */

  function esModeloMMC(valor) {
    if (typeof valor !== "string") return false;
    const norm = valor.trim().toLowerCase().replace(/\s+/g, "");
    return norm.startsWith("mmc") || norm.includes("m/m/c");
  }

  function normalizarModeloMMC(valor) {
    if (typeof valor !== "string" || !valor.trim()) {
      throw new ErrorValidacionLocal("Selecciona un modelo de cola válido.", "modelo");
    }
    const norm = valor.trim().toLowerCase().replace(/\s+/g, "");
    if (
      norm === MODELO_MMC_INFINITO ||
      norm === "infinito" ||
      norm === "mmc" ||
      norm === "m/m/c:(dg/∞/∞)" ||
      norm === "m/m/c:(dg/inf/inf)" ||
      norm === "m/m/c(dg/∞/∞)" ||
      norm === "m/m/cinfinito"
    ) {
      return MODELO_MMC_INFINITO;
    }
    if (
      norm === MODELO_MMC_FINITO ||
      norm === "finito" ||
      norm === "m/m/c:(dg/n/∞)" ||
      norm === "m/m/c:(dg/n/inf)" ||
      norm === "m/m/c(dg/n/∞)" ||
      norm === "m/m/cfinito"
    ) {
      return MODELO_MMC_FINITO;
    }
    throw new ErrorValidacionLocal(
      "Modelo M/M/c no reconocido. Usa mmc_infinito o mmc_finito.",
      "modelo"
    );
  }

  function contextoInfinitoMMC(rho, c) {
    const r = rho / c;
    if (r >= 1.0) {
      throw new ErrorValidacionLocal(
        `Para el modelo sin límite se requiere λ < c·μ (ρ/c < 1). Con estos valores ρ/c = ${formatoVisible(r)}.`,
        "c"
      );
    }
    const logRho = Math.log(rho);
    const logR = Math.log(r);
    const logPesos = [0.0];
    for (let n = 1; n < c; n += 1) {
      logPesos.push(n * logRho - lgamma(n + 1));
    }
    const logPesoC = c * logRho - lgamma(c + 1);
    const logSuma = logSumaExp([...logPesos, logPesoC - Math.log1p(-r)]);
    return { r, logRho, logR, logPesos, logPesoC, logSuma };
  }

  function pmfInfinitaMMC(n, ctx, c) {
    const logP =
      n < c
        ? ctx.logPesos[n] - ctx.logSuma
        : ctx.logPesoC + (n - c) * ctx.logR - ctx.logSuma;
    if (logP < -745.0) return 0.0;
    return recortarProb(Math.exp(logP));
  }

  function pmfFinitaMMC(rho, c, capacidad) {
    const logRho = Math.log(rho);
    const logPesos = [0.0];
    const lgammaC1 = lgamma(c + 1);
    const logC = Math.log(c);
    for (let n = 1; n <= capacidad; n += 1) {
      if (n <= c) {
        logPesos.push(n * logRho - lgamma(n + 1));
      } else {
        logPesos.push(n * logRho - lgammaC1 - (n - c) * logC);
      }
    }
    let maximo = -Infinity;
    for (let i = 0; i < logPesos.length; i += 1) {
      if (logPesos[i] > maximo) maximo = logPesos[i];
    }
    const pesos = logPesos.map((v) => Math.exp(v - maximo));
    const suma = fsum(pesos);
    if (!Number.isFinite(suma) || suma <= 0) {
      throw new ErrorValidacionLocal(
        "No fue posible normalizar la distribución con estos parámetros."
      );
    }
    return pesos.map((w) => recortarProb(w / suma));
  }

  function mmcInfinito(lam, mu, c, nMax) {
    const rho = lam / mu;
    if (!Number.isFinite(rho) || rho <= 0) {
      throw new ErrorValidacionLocal(
        "La relación ρ = λ/μ es inválida o demasiado pequeña.",
        "lambda"
      );
    }
    const ctx = contextoInfinitoMMC(rho, c);
    const r = ctx.r;
    const p0 = recortarProb(Math.exp(-ctx.logSuma));
    const pC = recortarProb(Math.exp(ctx.logPesoC - ctx.logSuma));
    const denom = (1.0 - r) ** 2;
    if (denom <= 0) {
      throw new ErrorValidacionLocal(
        "La utilización está demasiado cerca de 1 para calcular la cola."
      );
    }
    const lq = Math.max(0.0, (pC * r) / denom);
    const ls = lq + rho;
    const ws = ls / lam;
    const wq = lq / lam;

    let inactivos = 0.0;
    let activos = 0.0;
    const probsHastaC = [];
    for (let n = 0; n <= c; n += 1) {
      const p = pmfInfinitaMMC(n, ctx, c);
      probsHastaC.push(p);
      inactivos += (c - n) * p;
      activos += Math.min(n, c) * p;
    }
    const probCola = Math.max(0.0, 1.0 - fsum(probsHastaC));
    activos += c * probCola;
    inactivos = Math.max(0.0, Math.min(c, inactivos));
    activos = Math.max(0.0, Math.min(c, activos));

    const distribucion = [];
    let acumulada = 0.0;
    for (let n = 0; n <= nMax; n += 1) {
      const p = pmfInfinitaMMC(n, ctx, c);
      acumulada = recortarProb(acumulada + p);
      distribucion.push({
        n,
        p: redondear(p),
        acumulada: redondear(acumulada),
      });
      if (acumulada >= UMBRAL_CORTE_ACUMULADA) break;
    }

    const resultados = {
      rho: redondear(rho),
      rho_c: redondear(r),
      factor_utilizacion: redondear(r),
      utilizacion: redondear(activos / c),
      p0: redondear(p0),
      Ls: redondear(ls),
      Lq: redondear(lq),
      Ws: redondear(ws),
      Wq: redondear(wq),
      lambda_efectiva: redondear(lam),
      lambda_perdida: 0.0,
      pN: 0.0,
      servidores_inactivos: redondear(inactivos),
      servidores_activos: redondear(activos),
    };
    verificarResultados(resultados);

    const advertencias = [];
    if (r > 0.9999) {
      advertencias.push(
        "ρ/c está muy cerca de 1; las métricas de espera crecen rápidamente y son sensibles a pequeños cambios en λ, μ o c."
      );
    }

    return {
      modelo: MODELO_MMC_INFINITO,
      modelo_etiqueta: MODELOS_MMC[MODELO_MMC_INFINITO].etiqueta,
      parametros: { lambda: lam, mu, c, N: null, nMax },
      resultados,
      distribucion,
      total_filas: distribucion.length,
      advertencias,
    };
  }

  function mmcFinito(lam, mu, c, capacidad) {
    const rho = lam / mu;
    if (!Number.isFinite(rho) || rho <= 0) {
      throw new ErrorValidacionLocal("La relación ρ = λ/μ es inválida.", "lambda");
    }
    const r = rho / c;
    const probs = pmfFinitaMMC(rho, c, capacidad);
    const p0 = recortarProb(probs[0]);
    const pn = recortarProb(probs[probs.length - 1]);

    const lqTerms = [];
    for (let n = c + 1; n <= capacidad; n += 1) {
      lqTerms.push((n - c) * probs[n]);
    }
    const lq = Math.max(0.0, fsum(lqTerms));
    let lambdaEf = lam * (1.0 - pn);
    const lambdaPerd = lam * pn;
    if (lambdaEf < 0 && lambdaEf > -1e-12) lambdaEf = 0.0;
    const ls = lq + lambdaEf / mu;

    const advertencias = [];
    let wq;
    let ws;
    if (lambdaEf <= 1e-12 || !Number.isFinite(lambdaEf)) {
      wq = 0.0;
      ws = 0.0;
      advertencias.push(
        "La tasa efectiva de llegada es prácticamente 0; Wq y Ws se reportan como 0 porque casi todas las llegadas se rechazan."
      );
    } else {
      wq = lq / lambdaEf;
      ws = ls / lambdaEf;
    }

    const inactTerms = [];
    for (let n = 0; n <= Math.min(c, capacidad); n += 1) {
      inactTerms.push((c - n) * probs[n]);
    }
    const inactivos = Math.max(0.0, Math.min(c, fsum(inactTerms)));
    const activos = Math.max(0.0, Math.min(c, c - inactivos));

    const distribucion = [];
    let acumulada = 0.0;
    for (let i = 0; i < probs.length; i += 1) {
      const p = recortarProb(probs[i]);
      acumulada = recortarProb(acumulada + p);
      if (i === probs.length - 1 && Math.abs(acumulada - 1.0) < 1e-9) acumulada = 1.0;
      distribucion.push({
        n: i,
        p: redondear(p),
        acumulada: redondear(acumulada),
      });
    }

    const resultados = {
      rho: redondear(rho),
      rho_c: redondear(r),
      factor_utilizacion: redondear(r),
      utilizacion: redondear(activos / c),
      p0: redondear(p0),
      Ls: redondear(ls),
      Lq: redondear(lq),
      Ws: redondear(ws),
      Wq: redondear(wq),
      lambda_efectiva: redondear(lambdaEf),
      lambda_perdida: redondear(lambdaPerd),
      pN: redondear(pn),
      servidores_inactivos: redondear(inactivos),
      servidores_activos: redondear(activos),
    };
    verificarResultados(resultados);

    if (Math.abs(r - 1.0) <= TOLERANCIA_RHO_UNO) {
      advertencias.push("Se aplicaron las fórmulas del caso crítico ρ/c = 1.");
    }
    if (capacidad === c) {
      advertencias.push(
        "N = c: el sistema no tiene espacio de espera; las llegadas se rechazan cuando todos los servidores están ocupados."
      );
    }

    return {
      modelo: MODELO_MMC_FINITO,
      modelo_etiqueta: MODELOS_MMC[MODELO_MMC_FINITO].etiqueta,
      parametros: { lambda: lam, mu, c, N: capacidad, nMax: null },
      resultados,
      distribucion,
      total_filas: distribucion.length,
      advertencias,
    };
  }

  function calcularModeloMMC(datos) {
    const modelo = normalizarModeloMMC(datos.modelo);
    const lam = aFlotante(datos.lambda, "lambda", "λ (lambda)");
    const mu = aFlotante(datos.mu, "mu", "μ (mu)");
    const c = aEntero(datos.c, "c", "c (número de servidores)", 1, MAX_C);
    if (modelo === MODELO_MMC_INFINITO) {
      const nMax = aEntero(
        datos.nMax === undefined ? 50 : datos.nMax,
        "nMax",
        "nMax (corte de tabla)",
        1,
        MAX_NMAX,
        false
      );
      return mmcInfinito(lam, mu, c, nMax || 50);
    }
    const cap = aEntero(datos.N, "N", "N (capacidad del sistema)", c, MAX_N);
    return mmcFinito(lam, mu, c, cap);
  }

  function calcularProbabilidadMMC(datos) {
    const modelo = normalizarModeloMMC(datos.modelo);
    const lam = aFlotante(datos.lambda, "lambda", "λ (lambda)");
    const mu = aFlotante(datos.mu, "mu", "μ (mu)");
    const c = aEntero(datos.c, "c", "c (número de servidores)", 1, MAX_C);
    const rho = lam / mu;
    const tipo = datos.tipo;
    if (!["menor_igual", "mayor_igual", "rango"].includes(tipo)) {
      throw new ErrorValidacionLocal("El tipo debe ser menor_igual, mayor_igual o rango.", "tipo");
    }

    let limite;
    let cdf;
    let capacidad = null;
    if (modelo === MODELO_MMC_INFINITO) {
      const ctx = contextoInfinitoMMC(rho, c);
      limite = MAX_INDICE_PROBABILIDAD;
      cdf = (k) => {
        if (k < 0) return 0.0;
        if (k < c) {
          const arr = [];
          for (let n = 0; n <= k; n += 1) arr.push(pmfInfinitaMMC(n, ctx, c));
          return recortarProb(fsum(arr));
        }
        const pC = recortarProb(Math.exp(ctx.logPesoC - ctx.logSuma));
        const denom = -Math.expm1(ctx.logR);
        const exp = (k - c + 1) * ctx.logR;
        const cola = exp < -745 ? 0.0 : (pC * Math.exp(exp)) / denom;
        return recortarProb(1.0 - cola);
      };
    } else {
      capacidad = aEntero(datos.N, "N", "N (capacidad del sistema)", c, MAX_N);
      const probs = pmfFinitaMMC(rho, c, capacidad);
      limite = capacidad;
      cdf = (k) => {
        if (k < 0) return 0.0;
        if (k >= probs.length - 1) return 1.0;
        return recortarProb(fsum(probs.slice(0, k + 1)));
      };
    }

    let k = null;
    let a = null;
    let b = null;
    let entradas;
    if (tipo === "menor_igual" || tipo === "mayor_igual") {
      k = aEntero(datos.k, "k", "k", 0, limite);
      entradas = { k };
    } else {
      a = aEntero(datos.a, "a", "a", 0, limite);
      b = aEntero(datos.b, "b", "b", 0, limite);
      if (a > b) {
        throw new ErrorValidacionLocal("El límite inferior a debe ser menor o igual que b.", "a");
      }
      entradas = { a, b };
    }

    let probabilidad;
    if (tipo === "menor_igual") probabilidad = cdf(k);
    else if (tipo === "mayor_igual") probabilidad = recortarProb(1.0 - cdf(k - 1));
    else probabilidad = recortarProb(cdf(b) - cdf(a - 1));

    const descripcion =
      tipo === "menor_igual"
        ? `P(X ≤ ${k})`
        : tipo === "mayor_igual"
          ? `P(X ≥ ${k})`
          : `P(${a} ≤ X ≤ ${b})`;

    return {
      modelo,
      modelo_etiqueta: MODELOS_MMC[modelo].etiqueta,
      parametros: { lambda: lam, mu, c, N: capacidad },
      tipo,
      entradas,
      descripcion,
      probabilidad: redondear(probabilidad),
    };
  }

  /* ------------------------------------------------------------------------
     Módulo 3 · Monte Carlo (determinista con semilla, Poisson y Exponencial)
     ------------------------------------------------------------------------ */

  const MC_MIN_VARS = 1;
  const MC_MAX_VARS = 20;
  const MC_MIN_OBS = 10;
  const MC_MAX_OBS = 50_000;
  const MC_MAX_LAMBDA_POISSON = 10_000;
  const MC_MAX_EXP = 1_000_000_000;
  const MC_MIN_EXP = 1e-9;
  const MC_MAX_DATOS = 1_000_000;
  const MC_LIMITE_U = 1e-12;

  function crearPRNG(semilla) {
    // Mulberry32 sobre entero de 32 bits.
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
    if (u < MC_LIMITE_U) return MC_LIMITE_U;
    if (u > 1.0 - MC_LIMITE_U) return 1.0 - MC_LIMITE_U;
    return u;
  }

  // Aproximación racional de Acklam para Normal estándar inversa.
  function invNormCDF(p) {
    if (p <= 0 || p >= 1) return NaN;
    const a = [
      -3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2,
      1.38357751867269e2, -3.066479806614716e1, 2.506628277459239,
    ];
    const b = [
      -5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2,
      6.680131188771972e1, -1.328068155288572e1,
    ];
    const c = [
      -7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838,
      -2.549732539343734, 4.374664141464968, 2.938163982698783,
    ];
    const d = [
      7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996,
      3.754408661907416,
    ];
    const pLow = 0.02425;
    const pHigh = 1 - pLow;
    let q;
    let r;
    if (p < pLow) {
      q = Math.sqrt(-2 * Math.log(p));
      return (
        (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
        ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
      );
    }
    if (p <= pHigh) {
      q = p - 0.5;
      r = q * q;
      return (
        ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) /
        (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1)
      );
    }
    q = Math.sqrt(-2 * Math.log(1 - p));
    return (
      -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
    );
  }

  function poissonPmfCdf(lam) {
    const moda = Math.floor(lam);
    const sigma = Math.sqrt(lam);
    const limite = Math.min(2_000_000, Math.max(moda + 24, Math.ceil(lam + 12 * sigma + 16)));
    const logLam = Math.log(lam);
    const logPmf = new Float64Array(limite + 1);
    logPmf[moda] = -lam + moda * logLam - lgamma(moda + 1);
    for (let k = moda - 1; k >= 0; k -= 1) {
      logPmf[k] = logPmf[k + 1] + Math.log(k + 1) - logLam;
    }
    for (let k = moda + 1; k <= limite; k += 1) {
      logPmf[k] = logPmf[k - 1] + logLam - Math.log(k);
    }
    const pmf = new Array(limite + 1);
    for (let i = 0; i <= limite; i += 1) pmf[i] = Math.exp(logPmf[i]);
    const total = fsum(pmf);
    for (let i = 0; i <= limite; i += 1) pmf[i] /= total;
    const cdf = new Array(limite + 1);
    let ac = 0;
    for (let i = 0; i <= limite; i += 1) {
      ac += pmf[i];
      cdf[i] = ac;
    }
    cdf[limite] = 1.0;
    return [pmf, cdf];
  }

  function bisectRight(arr, x) {
    let lo = 0;
    let hi = arr.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (x < arr[mid]) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  }

  function bisectLeft(arr, x) {
    let lo = 0;
    let hi = arr.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (arr[mid] < x) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  function valorCompacto(v) {
    if (!Number.isFinite(v)) return 0;
    return Number(v.toPrecision(9));
  }

  function simularMontecarlo(datos) {
    if (!datos || typeof datos !== "object") {
      throw new ErrorValidacionLocal("El cuerpo de la solicitud no es válido.");
    }
    const distribucion = String(datos.distribucion || "").trim().toLowerCase();
    if (distribucion !== "poisson" && distribucion !== "exponencial") {
      throw new ErrorValidacionLocal("La distribución debe ser poisson o exponencial.", "distribucion");
    }
    const numVariables = aEntero(datos.num_variables, "num_variables", "num_variables", MC_MIN_VARS, MC_MAX_VARS);
    const numObs = aEntero(datos.num_observaciones, "num_observaciones", "num_observaciones", MC_MIN_OBS, MC_MAX_OBS);
    const modo = String(datos.modo_parametro || "global").trim().toLowerCase();
    if (modo !== "global" && modo !== "personalizado") {
      throw new ErrorValidacionLocal("El modo de parámetro debe ser global o personalizado.", "modo_parametro");
    }

    let confianza = 0.95;
    if (datos.confianza !== undefined && datos.confianza !== null && datos.confianza !== "") {
      let niv = Number(datos.confianza);
      if (niv > 1) niv /= 100;
      const match = [0.9, 0.95, 0.99].find((c) => Math.abs(niv - c) < 1e-9);
      if (!match) throw new ErrorValidacionLocal("El nivel de confianza debe ser 90 %, 95 % o 99 %.", "confianza");
      confianza = match;
    }
    const alpha = 1.0 - confianza;
    const z = invNormCDF(1.0 - alpha / 2.0);

    let semillaSol = null;
    let semilla;
    if (datos.semilla === null || datos.semilla === undefined || datos.semilla === "") {
      semilla = Math.floor(Math.random() * 2147483647) + 1;
    } else {
      semilla = aEntero(datos.semilla, "semilla", "semilla", -9007199254740991, 9007199254740991);
      semillaSol = semilla;
    }

    const parseTipo = (val) => {
      if (distribucion === "poisson") return "lambda";
      const t = String(val || "media").trim().toLowerCase();
      if (["media", "b", "beta"].includes(t)) return "media";
      if (["tasa", "lambda", "λ"].includes(t)) return "tasa";
      throw new ErrorValidacionLocal("El tipo de parámetro debe ser media o tasa.", "tipo_parametro");
    };

    const parseParam = (val, campo, tipo) => {
      const num = aFlotante(val, campo, campo);
      if (distribucion === "poisson") {
        if (num > MC_MAX_LAMBDA_POISSON) {
          throw new ErrorValidacionLocal(`λ (lambda) debe ser menor o igual a ${MC_MAX_LAMBDA_POISSON}.`, campo);
        }
        return { parametro: num, media: num, tasa: null };
      }
      if (tipo === "media") {
        if (num > MC_MAX_EXP) throw new ErrorValidacionLocal("La media (b) es demasiado grande.", campo);
        return { parametro: num, media: num, tasa: 1.0 / num };
      }
      if (num < MC_MIN_EXP || num > MC_MAX_EXP) {
        throw new ErrorValidacionLocal("La tasa (λ) está fuera de rango.", campo);
      }
      return { parametro: num, media: 1.0 / num, tasa: num };
    };

    const entradaVars = Array.isArray(datos.variables) ? datos.variables : [];
    let variablesCfg = [];
    let paramGlobalObj = null;

    if (modo === "global") {
      const tipoG = parseTipo(
        datos.tipo_parametro_global || datos.tipo_parametro || (entradaVars[0] && entradaVars[0].tipo_parametro)
      );
      const valG = datos.parametro_global ?? (entradaVars[0] && entradaVars[0].parametro);
      if (valG === undefined || valG === null || valG === "") {
        throw new ErrorValidacionLocal("Indica el parámetro global de la distribución.", "parametro_global");
      }
      const base = parseParam(valG, "parametro_global", tipoG);
      for (let i = 0; i < numVariables; i += 1) {
        const nom = (entradaVars[i] && entradaVars[i].nombre) || `V${i + 1}`;
        variablesCfg.push({
          indice: i,
          nombre: String(nom).trim().slice(0, 40) || `V${i + 1}`,
          parametro: base.parametro,
          tipo_parametro: tipoG,
          media: base.media,
          tasa: base.tasa,
        });
      }
      paramGlobalObj = { ...base, tipo_parametro: tipoG };
    } else {
      if (entradaVars.length !== numVariables) {
        throw new ErrorValidacionLocal(
          "La cantidad de configuraciones por variable no coincide con num_variables.",
          "variables"
        );
      }
      variablesCfg = entradaVars.map((item, i) => {
        const tipo = parseTipo(item?.tipo_parametro);
        const base = parseParam(item?.parametro, `parametro_v${i + 1}`, tipo);
        return {
          indice: i,
          nombre: String(item?.nombre || `V${i + 1}`).trim().slice(0, 40) || `V${i + 1}`,
          parametro: base.parametro,
          tipo_parametro: tipo,
          media: base.media,
          tasa: base.tasa,
        };
      });
    }

    if (numVariables * numObs > MC_MAX_DATOS) {
      throw new ErrorValidacionLocal(
        "La simulación solicitada es demasiado grande para guardar la base completa.",
        "num_observaciones"
      );
    }

    const rng = crearPRNG(semilla);
    const columnasU = Math.min(3, numVariables);
    const filas = Array.from({ length: numObs }, () => new Array(numVariables).fill(0));
    const uniformes = Array.from({ length: numObs }, () => new Array(columnasU).fill(0));
    const cachePoisson = new Map();
    const variablesOut = [];

    for (let iv = 0; iv < variablesCfg.length; iv += 1) {
      const vcfg = variablesCfg[iv];
      const valores = new Array(numObs);
      let mediaTeo;
      let varTeo;
      let tabla;
      let tablaInfo;

      if (distribucion === "poisson") {
        const lam = Number(vcfg.parametro);
        if (!cachePoisson.has(lam)) cachePoisson.set(lam, poissonPmfCdf(lam));
        const [pmf, cdf] = cachePoisson.get(lam);
        const conteos = new Map();
        let maxObs = 0;
        for (let p = 0; p < numObs; p += 1) {
          const u = uniformeAbierto(rng);
          let val = bisectRight(cdf, u);
          if (val >= cdf.length) val = cdf.length - 1;
          valores[p] = val;
          filas[p][iv] = val;
          if (iv < columnasU) uniformes[p][iv] = valorCompacto(u);
          conteos.set(val, (conteos.get(val) || 0) + 1);
          if (val > maxObs) maxObs = val;
        }
        mediaTeo = lam;
        varTeo = lam;
        let corte = Math.min(bisectLeft(cdf, 1 - 1e-12), cdf.length - 1);
        if (maxObs > corte) corte = Math.min(maxObs, cdf.length - 1);
        if (lam <= 120 && corte <= 200) {
          tabla = [];
          let acEmp = 0;
          for (let k = 0; k <= corte; k += 1) {
            const freq = conteos.get(k) || 0;
            const rel = freq / numObs;
            acEmp += rel;
            const ant = k > 0 ? cdf[k - 1] : 0;
            tabla.push({
              k,
              k_fin: k,
              etiqueta: String(k),
              p: redondear(pmf[k], 12),
              acumulada: redondear(cdf[k], 12),
              intervalo: `[${ant.toFixed(6)}, ${cdf[k].toFixed(6)})`,
              frecuencia: freq,
              frecuencia_relativa: redondear(rel, 10),
              frecuencia_acumulada: redondear(acEmp, 10),
              acumulada_empirica: redondear(acEmp, 10),
              es_intervalo: false,
            });
          }
          tablaInfo = {
            tipo: "individual",
            desde: 0,
            hasta: corte,
            nota: "Cada fila representa un valor k. El intervalo de u indica el rango que produce ese valor al aplicar la transformada inversa.",
          };
        } else {
          const sig = Math.sqrt(lam);
          let inf = Math.max(0, Math.floor(lam - 4 * sig));
          let sup = Math.ceil(lam + 4 * sig);
          const ancho = Math.max(1, Math.ceil((sup - inf + 1) / 60));
          inf = Math.floor(inf / ancho) * ancho;
          const cant = Math.max(1, Math.ceil((sup - inf + 1) / ancho));
          sup = inf + cant * ancho - 1;
          const freqs = new Array(cant).fill(0);
          for (const [k, f] of conteos.entries()) {
            const idx = k < inf ? 0 : k > sup ? cant - 1 : Math.min(cant - 1, Math.floor((k - inf) / ancho));
            freqs[idx] += f;
          }
          tabla = [];
          let acEmp = 0;
          for (let i = 0; i < cant; i += 1) {
            const ini = inf + i * ancho;
            const fin = Math.min(sup, ini + ancho - 1);
            const ant = ini > 0 ? cdf[ini - 1] : 0;
            const prob = Math.max(0, cdf[fin] - ant);
            const rel = freqs[i] / numObs;
            acEmp += rel;
            tabla.push({
              k: ini,
              k_fin: fin,
              etiqueta: ini === fin ? String(ini) : `${ini}–${fin}`,
              p: redondear(prob, 12),
              acumulada: redondear(cdf[fin], 12),
              intervalo: `[${ant.toFixed(6)}, ${cdf[fin].toFixed(6)})`,
              frecuencia: freqs[i],
              frecuencia_relativa: redondear(rel, 10),
              frecuencia_acumulada: redondear(acEmp, 10),
              acumulada_empirica: redondear(acEmp, 10),
              es_intervalo: ancho > 1,
            });
          }
          tablaInfo = {
            tipo: "intervalos",
            desde: inf,
            hasta: sup,
            ancho,
            nota: `λ = ${lam} es grande; se agrupan intervalos de ${ancho} valores de k.`,
          };
        }
      } else {
        const media = Number(vcfg.media);
        let maximo = 0;
        for (let p = 0; p < numObs; p += 1) {
          const u = uniformeAbierto(rng);
          const val = valorCompacto(-media * Math.log(u));
          valores[p] = val;
          filas[p][iv] = val;
          if (iv < columnasU) uniformes[p][iv] = valorCompacto(u);
          if (val > maximo) maximo = val;
        }
        if (!Number.isFinite(maximo) || maximo <= 0) maximo = 1;
        mediaTeo = media;
        varTeo = media * media;
        const bins = Math.max(12, Math.min(30, Math.round(Math.sqrt(numObs))));
        const ancho = maximo / bins || 1;
        const freqs = new Array(bins).fill(0);
        for (let p = 0; p < numObs; p += 1) {
          const idx = Math.max(0, Math.min(bins - 1, Math.floor(valores[p] / ancho)));
          freqs[idx] += 1;
        }
        tabla = [];
        let acEmp = 0;
        for (let i = 0; i < bins; i += 1) {
          const inf = i * ancho;
          const sup = inf + ancho;
          const marca = (inf + sup) / 2;
          const freq = freqs[i];
          const rel = freq / numObs;
          acEmp += rel;
          const dens = freq / (numObs * ancho);
          const pTeo = Math.exp(-inf / media) - Math.exp(-sup / media);
          const acTeo = 1 - Math.exp(-sup / media);
          const densTeo = Math.exp(-marca / media) / media;
          tabla.push({
            indice: i,
            k: i,
            limite_inferior: redondear(inf, 10),
            limite_superior: redondear(sup, 10),
            marca_clase: redondear(marca, 10),
            etiqueta: `${inf.toPrecision(4)}–${sup.toPrecision(4)}`,
            intervalo: `[${inf.toFixed(6)}, ${sup.toFixed(6)})`,
            p: redondear(pTeo, 12),
            acumulada: redondear(acTeo, 12),
            frecuencia: freq,
            frecuencia_relativa: redondear(rel, 10),
            frecuencia_acumulada: redondear(acEmp, 10),
            acumulada_empirica: redondear(acEmp, 10),
            densidad: redondear(dens, 10),
            densidad_teorica: redondear(densTeo, 10),
            probabilidad_teorica: redondear(pTeo, 12),
            es_intervalo: true,
          });
        }
        tablaInfo = {
          tipo: "histograma",
          desde: 0,
          hasta: redondear(maximo, 10),
          bins,
          ancho: redondear(ancho, 10),
          nota: `Histograma de ${bins} intervalos de clase construido con los valores simulados.`,
        };
      }

      const suma = fsum(valores);
      const mediaSim = suma / numObs;
      const sumSq = fsum(valores.map((x) => (x - mediaSim) ** 2));
      const varianzaSim = numObs > 1 ? sumSq / (numObs - 1) : 0;
      const desvSim = Math.sqrt(Math.max(0, varianzaSim));
      const errTip = desvSim / Math.sqrt(numObs);
      const margen = z * errTip;
      const errRel = mediaTeo ? (Math.abs(mediaSim - mediaTeo) / mediaTeo) * 100 : 0;
      const desvTeo = Math.sqrt(varTeo);

      let minV = Infinity;
      let maxV = -Infinity;
      for (let i = 0; i < numObs; i += 1) {
        if (valores[i] < minV) minV = valores[i];
        if (valores[i] > maxV) maxV = valores[i];
      }

      const maxPts = 80;
      const indicesSet = new Set();
      if (numObs <= maxPts) {
        for (let i = 1; i <= numObs; i += 1) indicesSet.add(i);
      } else {
        for (let i = 0; i < maxPts; i += 1) {
          indicesSet.add(Math.max(1, Math.min(numObs, Math.round(1 + (i * (numObs - 1)) / (maxPts - 1)))));
        }
      }
      const indicesConv = Array.from(indicesSet).sort((a, b) => a - b);
      const convergencia = [];
      let sigIdx = 0;
      let acumConv = 0;
      for (let pos = 1; pos <= numObs; pos += 1) {
        acumConv += valores[pos - 1];
        if (sigIdx < indicesConv.length && pos === indicesConv[sigIdx]) {
          convergencia.push({
            n: pos,
            media: redondear(acumConv / pos, 10),
            media_teorica: redondear(mediaTeo, 10),
          });
          sigIdx += 1;
        }
      }

      const etiqParam =
        distribucion === "poisson"
          ? `λ = ${vcfg.parametro}`
          : vcfg.tipo_parametro === "media"
            ? `b = ${vcfg.parametro} · λ = ${vcfg.tasa.toPrecision(6)}`
            : `λ = ${vcfg.parametro} · b = ${vcfg.media.toPrecision(6)}`;

      variablesOut.push({
        indice: iv,
        nombre: vcfg.nombre,
        parametro: vcfg.parametro,
        tipo_parametro: vcfg.tipo_parametro,
        parametro_etiqueta: etiqParam,
        media: redondear(vcfg.media, 10),
        tasa: vcfg.tasa !== null ? redondear(vcfg.tasa, 10) : null,
        media_teorica: redondear(mediaTeo, 10),
        varianza_teorica: redondear(varTeo, 10),
        desviacion_teorica: redondear(desvTeo, 10),
        n: numObs,
        media_simulada: redondear(mediaSim, 10),
        varianza_simulada: redondear(varianzaSim, 10),
        desviacion_simulada: redondear(desvSim, 10),
        error_tipico: redondear(errTip, 10),
        ic_inferior: redondear(mediaSim - margen, 10),
        ic_superior: redondear(mediaSim + margen, 10),
        error_relativo_pct: redondear(errRel, 8),
        minimo: redondear(minV, 10),
        maximo: redondear(maxV, 10),
        convergencia,
        tabla,
        tabla_info: tablaInfo,
      });
    }

    const totalV = variablesOut.length;
    const enIC = variablesOut.filter((v) => v.ic_inferior <= v.media_teorica && v.media_teorica <= v.ic_superior).length;
    const resumenGlobal = {
      media_simulada_promedio: redondear(fsum(variablesOut.map((v) => v.media_simulada)) / totalV, 10),
      media_teorica_promedio: redondear(fsum(variablesOut.map((v) => v.media_teorica)) / totalV, 10),
      error_relativo_promedio_pct: redondear(fsum(variablesOut.map((v) => v.error_relativo_pct)) / totalV, 8),
      variables_en_intervalo: enIC,
      cobertura_ic_pct: redondear((enIC / totalV) * 100, 6),
    };

    const datosCompletos = {
      total: numObs,
      variables: variablesOut.map((v) => v.nombre),
      columnas_u: Array.from({ length: columnasU }, (_, i) => i),
      filas,
      uniformes,
    };

    const cantPrev = Math.min(50, numObs);
    const vistaPrevia = {
      filas: Array.from({ length: cantPrev }, (_, i) => ({
        observacion: i + 1,
        valores: filas[i],
        uniformes: uniformes[i],
      })),
      columnas_u: datosCompletos.columnas_u,
      variables: datosCompletos.variables,
      total: numObs,
      limite: 50,
    };

    return {
      configuracion: {
        distribucion,
        distribucion_etiqueta: distribucion === "poisson" ? "Poisson" : "Exponencial",
        num_variables: numVariables,
        num_observaciones: numObs,
        modo_parametro: modo,
        confianza,
        alpha,
        z,
        semilla,
        semilla_solicitada: semillaSol,
        parametro_global: paramGlobalObj,
        variables: variablesCfg,
      },
      variables: variablesOut,
      resumen_global: resumenGlobal,
      vista_previa: vistaPrevia,
      datos: datosCompletos,
    };
  }

  /* ------------------------------------------------------------------------
     Almacenamiento local (localStorage + respaldo en memoria, cero SQLite)
     ------------------------------------------------------------------------ */

  const memoria = {
    analitico: [],
    mmc: [],
    montecarlo: [],
    restaurante: [],
    seq: { analitico: 1, mmc: 1, montecarlo: 1, restaurante: 1 },
  };

  function claveStorage(modulo) {
    return `simulab:local:${modulo}:v1`;
  }

  function leerColeccion(modulo) {
    // Durante la sesión la memoria es la fuente autoritativa: conserva los
    // datos completos aunque localStorage haya guardado una versión recortada.
    if (memoria[modulo] && memoria[modulo].length > 0) {
      return { items: memoria[modulo], nextId: memoria.seq[modulo] || 1 };
    }
    try {
      if (typeof localStorage !== "undefined") {
        const raw = localStorage.getItem(claveStorage(modulo));
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && Array.isArray(parsed.items)) return parsed;
        }
      }
    } catch {
      // Fallback a memoria.
    }
    return { items: memoria[modulo] || [], nextId: memoria.seq[modulo] || 1 };
  }

  function recortarRegistro(item) {
    // Elimina los campos pesados para que el resumen quepa en la cuota de
    // localStorage. La versión completa se conserva en `memoria` durante la sesión.
    const copia = { ...item };
    if (Object.prototype.hasOwnProperty.call(copia, "_datos")) {
      delete copia._datos;
      copia._datos_omitidos = true;
    }
    if (Array.isArray(copia.variables)) {
      copia.variables = copia.variables.map((v) =>
        v && typeof v === "object" ? { ...v, tabla: null, tabla_info: null } : v
      );
    }
    if (Array.isArray(copia.eventos)) {
      delete copia.eventos;
      copia.eventos_omitidos = true;
    }
    if (Array.isArray(copia.serieTemporal)) {
      delete copia.serieTemporal;
      copia.serie_temporal_omitida = true;
    }
    return copia;
  }

  function guardarColeccion(modulo, col) {
    memoria[modulo] = col.items;
    memoria.seq[modulo] = col.nextId;

    if (typeof localStorage === "undefined") {
      return true;
    }

    try {
      localStorage.setItem(claveStorage(modulo), JSON.stringify(col));
      return true;
    } catch {
      // Si excede la cuota (p. ej. Monte Carlo o Restaurante muy grandes),
      // recorta los campos pesados y conserva al menos un resumen persistente.
      try {
        const reducida = {
          nextId: col.nextId,
          items: col.items.slice(0, 10).map(recortarRegistro),
        };
        localStorage.setItem(claveStorage(modulo), JSON.stringify(reducida));
        return true;
      } catch {
        return false;
      }
    }
  }

  function insertarRegistro(modulo, registro) {
    const col = leerColeccion(modulo);
    const id = col.nextId || 1;
    const item = { ...registro, id };
    col.items.unshift(item);
    if (col.items.length > 40) col.items.length = 40;
    col.nextId = id + 1;
    const persistido = guardarColeccion(modulo, col);
    return { ...item, persistido };
  }

  function listarRegistros(modulo, limite = 20, offset = 0) {
    const col = leerColeccion(modulo);
    const total = col.items.length;
    const ini = Math.min(Math.max(0, offset), total);
    const fin = Math.min(ini + limite, total);
    return { items: col.items.slice(ini, fin), total, limite, offset: ini };
  }

  function obtenerRegistro(modulo, id) {
    const col = leerColeccion(modulo);
    return col.items.find((x) => Number(x.id) === Number(id)) || null;
  }

  function eliminarRegistro(modulo, id) {
    const col = leerColeccion(modulo);
    const antes = col.items.length;
    col.items = col.items.filter((x) => Number(x.id) !== Number(id));
    if (col.items.length === antes) return false;
    guardarColeccion(modulo, col);
    return true;
  }

  function ahoraISO() {
    return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  }

  /* ------------------------------------------------------------------------
     Enrutador local compatible con las rutas /api/* existentes
     ------------------------------------------------------------------------ */

  async function request(ruta, opciones = {}) {
    const method = (opciones.method || "GET").toUpperCase();
    const body = opciones.body || null;
    const url = new URL(ruta, "http://local.simulab");
    const path = url.pathname;
    const params = url.searchParams;

    if (path === "/api/calcular" && method === "POST") {
      const timestamp = ahoraISO();
      if (esModeloMMC(body?.modelo)) {
        const calc = calcularModeloMMC(body);
        const guardado = insertarRegistro("mmc", {
          timestamp,
          modulo: "mmc",
          ...calc,
        });
        return {
          ok: true,
          mensaje: "Cálculo realizado y guardado localmente.",
          calculo: guardado,
        };
      }
      const calc = calcularModeloMM1(body);
      const guardado = insertarRegistro("analitico", {
        timestamp,
        modulo: "analitico",
        ...calc,
      });
      return {
        ok: true,
        mensaje: "Cálculo realizado y guardado localmente.",
        calculo: guardado,
      };
    }

    if (path === "/api/probabilidad" && method === "POST") {
      const res = esModeloMMC(body?.modelo)
        ? calcularProbabilidadMMC(body)
        : calcularProbabilidadMM1(body);
      return { ok: true, ...res };
    }

    if (path === "/api/historial" && method === "GET") {
      const modulo = (params.get("modulo") || "analitico").trim().toLowerCase();
      const limite = Math.max(1, Math.min(100, Number(params.get("limite")) || 20));
      const offset = Math.max(0, Number(params.get("offset")) || 0);
      const res = listarRegistros(modulo === "mmc" ? "mmc" : "analitico", limite, offset);
      return {
        ok: true,
        modulo: modulo === "mmc" ? "mmc" : "analitico",
        total: res.total,
        limite: res.limite,
        offset: res.offset,
        calculos: res.items,
      };
    }

    const matchCalculo = path.match(/^\/api\/calculo\/(\d+)$/);
    if (matchCalculo) {
      const id = Number(matchCalculo[1]);
      const modulo = (params.get("modulo") || "analitico").trim().toLowerCase() === "mmc"
        ? "mmc"
        : "analitico";
      if (method === "GET") {
        const item = obtenerRegistro(modulo, id);
        if (!item) throw new ErrorValidacionLocal("No existe un cálculo con ese identificador.", null, 404);
        return { ok: true, calculo: item };
      }
      if (method === "DELETE") {
        const ok = eliminarRegistro(modulo, id);
        if (!ok) throw new ErrorValidacionLocal("No existe un cálculo con ese identificador.", null, 404);
        return { ok: true, mensaje: "Cálculo eliminado correctamente." };
      }
    }

    if (path === "/api/montecarlo/simular" && method === "POST") {
      const timestamp = ahoraISO();
      const sim = simularMontecarlo(body);
      const cfg = sim.configuracion;
      const recursoCompleto = {
        timestamp,
        distribucion: cfg.distribucion,
        distribucion_etiqueta: cfg.distribucion_etiqueta,
        num_variables: cfg.num_variables,
        num_observaciones: cfg.num_observaciones,
        semilla: cfg.semilla,
        semilla_solicitada: cfg.semilla_solicitada,
        confianza: cfg.confianza,
        alpha: cfg.alpha,
        z: cfg.z,
        modo_parametro: cfg.modo_parametro,
        parametro_global: cfg.parametro_global,
        variables: sim.variables,
        resumen_global: sim.resumen_global,
        vista_previa: sim.vista_previa,
        total_observaciones: cfg.num_observaciones,
        _datos: sim.datos,
      };
      const guardado = insertarRegistro("montecarlo", recursoCompleto);
      return {
        ok: true,
        mensaje: "Simulación realizada y guardada localmente.",
        persistido: guardado.persistido,
        simulacion: guardado,
      };
    }

    if (path === "/api/montecarlo/historial" && method === "GET") {
      const limite = Math.max(1, Math.min(100, Number(params.get("limite")) || 20));
      const offset = Math.max(0, Number(params.get("offset")) || 0);
      const res = listarRegistros("montecarlo", limite, offset);
      return {
        ok: true,
        total: res.total,
        limite: res.limite,
        offset: res.offset,
        simulaciones: res.items,
      };
    }

    const matchMcHist = path.match(/^\/api\/montecarlo\/historial\/(\d+)$/);
    if (matchMcHist) {
      const id = Number(matchMcHist[1]);
      if (method === "GET") {
        const item = obtenerRegistro("montecarlo", id);
        if (!item) throw new ErrorValidacionLocal("No existe una simulación con ese identificador.", null, 404);
        return { ok: true, simulacion: item };
      }
      if (method === "DELETE") {
        const ok = eliminarRegistro("montecarlo", id);
        if (!ok) throw new ErrorValidacionLocal("No existe una simulación con ese identificador.", null, 404);
        return { ok: true, mensaje: "Simulación eliminada correctamente." };
      }
    }

    const matchMcVar = path.match(/^\/api\/montecarlo\/simulacion\/(\d+)\/variable\/(\d+)$/);
    if (matchMcVar && method === "GET") {
      const id = Number(matchMcVar[1]);
      const idx = Number(matchMcVar[2]);
      const item = obtenerRegistro("montecarlo", id);
      if (!item) throw new ErrorValidacionLocal("No existe una simulación con ese identificador.", null, 404);
      const variable = (item.variables || [])[idx];
      if (!variable) throw new ErrorValidacionLocal("El índice de la variable no existe en esta simulación.", "variable");
      return {
        ok: true,
        distribucion: item.distribucion,
        distribucion_etiqueta: item.distribucion_etiqueta,
        variable,
      };
    }

    const matchMcDatos = path.match(/^\/api\/montecarlo\/simulacion\/(\d+)\/datos$/);
    if (matchMcDatos && method === "GET") {
      const id = Number(matchMcDatos[1]);
      const item = obtenerRegistro("montecarlo", id);
      if (!item || !item._datos) {
        throw new ErrorValidacionLocal("No hay datos de muestra disponibles para esta simulación.", null, 404);
      }
      const datos = item._datos;
      const offset = Math.max(0, Number(params.get("offset")) || 0);
      const limite = Math.max(1, Math.min(200, Number(params.get("limite")) || 50));
      const incluirU = ["1", "true", "si", "sí"].includes((params.get("incluir_u") || "").toLowerCase());
      const varU = Number(params.get("variable_u")) || 0;
      const total = datos.total || datos.filas.length;
      const ini = Math.min(offset, total);
      const fin = Math.min(ini + limite, total);
      const colsU = datos.columnas_u || [];
      const posU = incluirU && colsU.includes(varU) ? colsU.indexOf(varU) : null;
      const filas = [];
      for (let i = ini; i < fin; i += 1) {
        const fila = { observacion: i + 1, valores: datos.filas[i] };
        if (posU !== null) {
          fila.u = datos.uniformes[i] ? datos.uniformes[i][posU] : null;
        }
        filas.push(fila);
      }
      return {
        ok: true,
        total,
        offset: ini,
        limite,
        filas,
        variables: datos.variables || [],
        columnas_u: colsU,
        variable_u: posU !== null ? varU : null,
        incluir_u: posU !== null,
      };
    }

    throw new ErrorValidacionLocal(`Ruta local no soportada: ${method} ${path}`, null, 404);
  }

  return {
    ErrorValidacionLocal,
    redondear,
    recortarProb,
    fsum,
    lgamma,
    crearPRNG,
    uniformeAbierto,
    calcularModeloMM1,
    calcularProbabilidadMM1,
    calcularModeloMMC,
    calcularProbabilidadMMC,
    simularMontecarlo,
    insertarRegistro,
    listarRegistros,
    obtenerRegistro,
    eliminarRegistro,
    request,
  };
});
