import { useMemo, useRef, useState } from "react";
import FileUploader from "./components/FileUploader.jsx";
import CycleSelector from "./components/CycleSelector.jsx";
import MessagePreview from "./components/MessagePreview.jsx";
import SendButton from "./components/SendButton.jsx";
import LogPanel from "./components/LogPanel.jsx";
import { CYCLES } from "./constants/cycles.js";
import { parseExcel, FORMATO_CONSOLIDADO } from "./utils/parseExcel.js";
import { buildSmsMessage, cycleDateProblem, SMS_LIMIT } from "./utils/message.js";

// Se define en build con VITE_SEND_ENDPOINT (ver .env.example).
// El fallback es solo para desarrollo local.
const SEND_ENDPOINT =
  import.meta.env.VITE_SEND_ENDPOINT || "http://localhost:3001/send-sms";

// Lotes chicos: 2974 envios en una sola peticion se mueren por timeout del proxy.
// 25 por lote mantiene cada peticion muy por debajo de los 30-60 s tipicos de un proxy.
const BATCH_SIZE = 25;

const CYCLES_STORAGE_KEY = "acuarela-sms-ciclos";
const API_KEY_STORAGE_KEY = "acuarela-sms-clave";

function readStorage(key) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key, value) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Modo privado o almacenamiento lleno: la app sigue funcionando sin recordar.
  }
}

// Las fechas editadas en la interfaz se guardan en el navegador para no perderlas al recargar.
function loadCycles() {
  let saved = {};
  try {
    saved = JSON.parse(readStorage(CYCLES_STORAGE_KEY) || "{}") || {};
  } catch {
    saved = {};
  }

  return Object.fromEntries(
    Object.entries(CYCLES).map(([id, cycle]) => {
      const fecha = saved[id]?.fechaMaxima;
      if (cycle.pendiente || typeof fecha !== "string" || !fecha.trim()) {
        return [id, cycle];
      }
      return [id, { ...cycle, fechaMaxima: fecha }];
    })
  );
}

// Error que debe detener todo el envio (clave mala, backend sin configurar),
// no solo marcar un lote como fallido.
class FatalSendError extends Error {}

async function postSms(body, apiKey) {
  const response = await fetch(SEND_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Api-Key": apiKey,
    },
    body: JSON.stringify(body),
  });

  const payload = await response.json().catch(() => ({}));

  if (response.status === 401 || response.status === 503) {
    throw new FatalSendError(payload.error || "El backend rechazo la clave de envio.");
  }

  if (!response.ok) {
    throw new Error(payload.error || "El backend rechazo el envio.");
  }

  return payload;
}

function resultLogFields(result) {
  return {
    status: result?.status === "sent" ? "sent" : "failed",
    error: result?.error || "",
    sid: result?.sid || "",
    duplicado: Boolean(result?.duplicate),
  };
}

const emptyData = {
  validos: [],
  invalidos: [],
  total: 0,
  formato: null,
  duplicados: [],
  segmentos: 0,
  conTildes: 0,
};

function chunk(list, size) {
  const chunks = [];
  for (let i = 0; i < list.length; i += size) {
    chunks.push(list.slice(i, i + size));
  }
  return chunks;
}

export default function App() {
  const [cycles, setCycles] = useState(loadCycles);
  const [apiKey, setApiKey] = useState(() => readStorage(API_KEY_STORAGE_KEY) || "");
  const [sendError, setSendError] = useState("");
  const [multiCycleEnabled, setMultiCycleEnabled] = useState(false);
  const [activeCycleId, setActiveCycleId] = useState("1");
  const [selectedCycleIds, setSelectedCycleIds] = useState(["1"]);
  const [fileName, setFileName] = useState("");
  const [excelData, setExcelData] = useState(emptyData);
  const [parseState, setParseState] = useState("idle");
  const [parseError, setParseError] = useState("");
  const [sentLogs, setSentLogs] = useState([]);
  const [failedLogs, setFailedLogs] = useState([]);
  const [sendState, setSendState] = useState("idle");
  const [progress, setProgress] = useState({ current: 0, total: 0 });
  const [showConfetti, setShowConfetti] = useState(false);
  const cancelRef = useRef(false);

  const activeCycle = cycles[activeCycleId];
  // El Excel consolidado trae un mensaje ya redactado por fila: no se usan ciclos.
  const isConsolidado = excelData.formato === FORMATO_CONSOLIDADO;
  const selectedMessages = useMemo(
    () =>
      Object.entries(cycles)
        .filter(([cycleId, cycle]) => selectedCycleIds.includes(cycleId) && !cycle.pendiente)
        .map(([cycleId, cycle]) => ({
          cycleId,
          cycleName: cycle.name,
          message: buildSmsMessage(cycle),
        })),
    [cycles, selectedCycleIds]
  );

  const dateProblems = useMemo(
    () =>
      isConsolidado
        ? []
        : selectedCycleIds
            .map((cycleId) => cycleDateProblem(cycles[cycleId]))
            .filter(Boolean),
    [isConsolidado, cycles, selectedCycleIds]
  );

  const fixedCount = useMemo(
    () => excelData.invalidos.filter((row) => row.razon === "Número fijo").length,
    [excelData.invalidos]
  );

  const stats = {
    total: excelData.total,
    validos: excelData.validos.length,
    invalidos: excelData.invalidos.length,
    fijos: fixedCount,
  };

  // En consolidado la vista previa son mensajes reales del archivo, no plantillas de ciclo.
  const previewMessages = useMemo(() => {
    if (!isConsolidado) return selectedMessages;

    return excelData.validos.slice(0, 3).map((row) => ({
      cycleId: `fila-${row.fila}`,
      cycleName: row.nombre || `Fila ${row.fila}`,
      message: row.mensaje,
    }));
  }, [isConsolidado, selectedMessages, excelData.validos]);

  async function handleFileSelect(file) {
    if (!file) return;

    setFileName(file.name);
    setParseState("loading");
    setParseError("");
    setExcelData(emptyData);
    setSentLogs([]);
    setFailedLogs([]);
    setSendState("idle");
    setSendError("");
    setProgress({ current: 0, total: 0 });
    setShowConfetti(false);

    try {
      const parsed = await parseExcel(file);
      setExcelData(parsed);
      setParseState("done");
    } catch (error) {
      setParseState("error");
      setParseError(error.message || "No se pudo leer el archivo Excel.");
    }
  }

  function cancelSend() {
    cancelRef.current = true;
  }

  // Envio consolidado: cada fila lleva su propio texto, agrupado en lotes.
  async function sendConsolidatedSms() {
    const recipients = excelData.validos;
    const batches = chunk(recipients, BATCH_SIZE);
    let processed = 0;

    setSendState("loading");
    setSendError("");
    setSentLogs([]);
    setFailedLogs([]);
    setProgress({ current: 0, total: recipients.length });
    setShowConfetti(false);
    cancelRef.current = false;

    let failedCount = 0;
    let aborted = false;

    for (const batch of batches) {
      if (cancelRef.current) break;

      const byRef = new Map(batch.map((row) => [row.fila, row]));

      try {
        const payload = await postSms(
          {
            items: batch.map((row) => ({
              number: row.telefono,
              message: row.mensaje,
              ref: row.fila,
            })),
          },
          apiKey.trim()
        );

        const results = Array.isArray(payload.results) ? payload.results : [];

        results.forEach((result) => {
          const row = byRef.get(result.ref) || {};
          const logItem = {
            ...row,
            cycleId: `fila-${row.fila ?? result.ref}`,
            cycleName: row.nombre || "",
            number: result.number,
            ...resultLogFields(result),
          };

          if (logItem.status === "sent") {
            setSentLogs((current) => [...current, logItem]);
          } else {
            failedCount += 1;
            setFailedLogs((current) => [...current, logItem]);
          }
        });

        // Si el backend devolvio menos resultados que envios, marcamos el resto como fallido
        // para que ninguna fila quede en silencio.
        const respondidos = new Set(results.map((result) => result.ref));
        batch
          .filter((row) => !respondidos.has(row.fila))
          .forEach((row) => {
            failedCount += 1;
            setFailedLogs((current) => [
              ...current,
              {
                ...row,
                cycleId: `fila-${row.fila}`,
                cycleName: row.nombre || "",
                number: row.telefono,
                status: "failed",
                error: "El backend no devolvio resultado para esta fila.",
              },
            ]);
          });
      } catch (error) {
        if (error instanceof FatalSendError) {
          // Nada de este lote salio: se detiene todo en vez de marcar miles de filas como fallidas.
          aborted = true;
          setSendError(`Envio detenido: ${error.message}`);
          break;
        }

        batch.forEach((row) => {
          failedCount += 1;
          setFailedLogs((current) => [
            ...current,
            {
              ...row,
              cycleId: `fila-${row.fila}`,
              cycleName: row.nombre || "",
              number: row.telefono,
              status: "failed",
              error: error.message || "Error de conexion con el backend.",
            },
          ]);
        });
      }

      processed += batch.length;
      setProgress({ current: processed, total: recipients.length });
    }

    setSendState("done");

    if (!aborted && !cancelRef.current && recipients.length > 0 && failedCount === 0) {
      setShowConfetti(true);
      window.setTimeout(() => setShowConfetti(false), 3800);
    }
  }

  async function sendAllSms() {
    if (isConsolidado) {
      await sendConsolidatedSms();
      return;
    }

    const recipients = excelData.validos;
    const messagesToSend = selectedMessages;
    const totalSends = recipients.length * messagesToSend.length;
    let processed = 0;

    setSendState("loading");
    setSendError("");
    setSentLogs([]);
    setFailedLogs([]);
    setProgress({ current: 0, total: totalSends });
    setShowConfetti(false);
    cancelRef.current = false;

    const sent = [];
    const failed = [];
    let aborted = false;

    for (const cycleMessage of messagesToSend) {
      if (cancelRef.current || aborted) break;

      for (const recipient of recipients) {
        if (cancelRef.current) break;

        try {
          const payload = await postSms(
            {
              numbers: [recipient.telefono],
              message: cycleMessage.message,
            },
            apiKey.trim()
          );

          const result = payload.results?.[0];
          const logItem = {
            ...recipient,
            cycleId: cycleMessage.cycleId,
            cycleName: cycleMessage.cycleName,
            number: recipient.telefono,
            ...resultLogFields(result),
            error: result ? result.error || "" : "El backend no devolvio resultado.",
          };

          if (logItem.status === "sent") {
            sent.push(logItem);
            setSentLogs((current) => [...current, logItem]);
          } else {
            failed.push(logItem);
            setFailedLogs((current) => [...current, logItem]);
          }
        } catch (error) {
          if (error instanceof FatalSendError) {
            aborted = true;
            setSendError(`Envio detenido: ${error.message}`);
            break;
          }

          const logItem = {
            ...recipient,
            cycleId: cycleMessage.cycleId,
            cycleName: cycleMessage.cycleName,
            number: recipient.telefono,
            status: "failed",
            error: error.message || "Error de conexion con el backend.",
          };
          failed.push(logItem);
          setFailedLogs((current) => [...current, logItem]);
        }

        processed += 1;
        setProgress({ current: processed, total: totalSends });
      }
    }

    setSendState("done");

    if (!aborted && !cancelRef.current && totalSends > 0 && failed.length === 0) {
      setShowConfetti(true);
      window.setTimeout(() => setShowConfetti(false), 3800);
    }
  }

  function handleMultiCycleChange(enabled) {
    setMultiCycleEnabled(enabled);

    if (!enabled) {
      setSelectedCycleIds([activeCycleId]);
    }
  }

  function handleCycleSelect(cycleId) {
    const cycle = cycles[cycleId];
    if (!cycle || cycle.pendiente) return;

    if (!multiCycleEnabled) {
      setActiveCycleId(cycleId);
      setSelectedCycleIds([cycleId]);
      return;
    }

    const isSelected = selectedCycleIds.includes(cycleId);

    if (isSelected && activeCycleId !== cycleId) {
      setActiveCycleId(cycleId);
      return;
    }

    if (isSelected && selectedCycleIds.length > 1) {
      const nextSelection = selectedCycleIds.filter((id) => id !== cycleId);
      setSelectedCycleIds(nextSelection);
      setActiveCycleId(nextSelection[0]);
      return;
    }

    if (!isSelected) {
      setSelectedCycleIds([...selectedCycleIds, cycleId]);
    }

    setActiveCycleId(cycleId);
  }

  function handleCycleSave(cycleId, updates) {
    setCycles((currentCycles) => {
      const nextCycles = {
        ...currentCycles,
        [cycleId]: {
          ...currentCycles[cycleId],
          ...updates,
        },
      };

      const toStore = Object.fromEntries(
        Object.entries(nextCycles)
          .filter(([, cycle]) => !cycle.pendiente)
          .map(([id, cycle]) => [id, { fechaMaxima: cycle.fechaMaxima }])
      );
      writeStorage(CYCLES_STORAGE_KEY, JSON.stringify(toStore));

      return nextCycles;
    });
  }

  function handleApiKeyChange(value) {
    setApiKey(value);
    setSendError("");
    writeStorage(API_KEY_STORAGE_KEY, value.trim());
  }

  const messageTooLong =
    !isConsolidado &&
    selectedMessages.some((cycleMessage) => cycleMessage.message.length > SMS_LIMIT);
  const missingApiKey = apiKey.trim().length === 0;
  const canSend =
    parseState === "done" &&
    stats.validos > 0 &&
    (isConsolidado || selectedMessages.length > 0) &&
    !messageTooLong &&
    dateProblems.length === 0 &&
    !missingApiKey &&
    sendState !== "loading";

  let disabledReason = isConsolidado
    ? "Carga un Excel con numeros validos."
    : "Carga un Excel con numeros validos y selecciona al menos un ciclo.";
  if (parseState === "done" && stats.validos > 0) {
    if (missingApiKey) disabledReason = "Escribe la clave de envio.";
    else if (dateProblems.length > 0) disabledReason = dateProblems[0];
    else if (messageTooLong) disabledReason = "El SMS supera 160 caracteres.";
  }

  return (
    <main className="app-shell">
      {showConfetti && <Confetti />}

      <header className="app-header">
        <div>
          <p className="eyebrow">Acueducto La Acuarela</p>
          <h1>Acuarela SMS</h1>
        </div>
        <span className="internal-badge">Sistema interno</span>
      </header>

      <section className="workspace">
        <div className="left-column">
          <FileUploader
            fileName={fileName}
            status={parseState}
            error={parseError}
            stats={stats}
            onFileSelect={handleFileSelect}
          />

          {isConsolidado ? (
            <ConsolidatedSummary data={excelData} />
          ) : (
            <CycleSelector
              cycles={cycles}
              activeCycleId={activeCycleId}
              selectedCycleIds={selectedCycleIds}
              multiCycleEnabled={multiCycleEnabled}
              onMultiCycleChange={handleMultiCycleChange}
              onSelect={handleCycleSelect}
              onSaveCycle={handleCycleSave}
            />
          )}

          <MessagePreview
            messages={previewMessages}
            limit={SMS_LIMIT}
            stats={stats}
            unitLabel={isConsolidado ? "ejemplos" : "ciclos"}
            note={
              isConsolidado
                ? `Mensaje personalizado por fila. Se muestran ${previewMessages.length} de ${stats.validos}.`
                : ""
            }
          />

          {dateProblems.length > 0 && (
            <section className="panel">
              {dateProblems.map((problem) => (
                <p className="form-error" key={problem}>
                  {problem}
                </p>
              ))}
            </section>
          )}

          <ApiKeyField
            value={apiKey}
            onChange={handleApiKeyChange}
            disabled={sendState === "loading"}
          />

          {sendError && <p className="form-error">{sendError}</p>}

          <SendButton
            canSend={canSend}
            disabledReason={disabledReason}
            status={sendState}
            count={stats.validos}
            cycleCount={isConsolidado ? 1 : selectedMessages.length}
            cycleName={
              isConsolidado
                ? "mensaje personalizado"
                : selectedMessages[0]?.cycleName || activeCycle.name
            }
            totalMessages={
              isConsolidado ? stats.validos : stats.validos * selectedMessages.length
            }
            personalizado={isConsolidado}
            onConfirm={sendAllSms}
            onCancel={cancelSend}
          />
        </div>

        <LogPanel
          sent={sentLogs}
          failed={failedLogs}
          skipped={excelData.invalidos}
          progress={progress}
          status={sendState}
        />
      </section>
    </main>
  );
}

function ConsolidatedSummary({ data }) {
  const extras = Math.max(0, data.segmentos - data.validos.length);

  return (
    <section className="panel">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">Archivo consolidado</p>
          <h2>Mensaje por destinatario</h2>
        </div>
      </div>

      <div className="cycle-detail">
        <div className="cycle-row">
          <span>Hoja</span>
          <strong>{data.hoja}</strong>
        </div>
        <div className="cycle-row">
          <span>Segmentos a facturar</span>
          <strong>{data.segmentos}</strong>
        </div>
        <div className="cycle-row">
          <span>Celulares repetidos</span>
          <strong>{data.duplicados.length}</strong>
        </div>
      </div>

      {extras > 0 && (
        <p className="form-error">
          {extras} segmento(s) extra a facturar. Algunos mensajes traen caracteres
          que no se pudieron convertir a GSM-7 (emojis, simbolos raros) o usan
          € {"{ } [ ]"} que cuentan doble. Revisalos con "npm run check" antes de enviar.
        </p>
      )}

      {data.duplicados.length > 0 && (
        <p className="form-error">
          Hay {data.duplicados.length} celular(es) repetidos: esas personas
          recibiran mas de un SMS.
        </p>
      )}
    </section>
  );
}

function ApiKeyField({ value, onChange, disabled }) {
  return (
    <section className="panel">
      <label className="cycle-field">
        <span>Clave de envio</span>
        <input
          type="password"
          autoComplete="off"
          value={value}
          disabled={disabled}
          placeholder="La entrega el administrador del sistema"
          onChange={(event) => onChange(event.target.value)}
        />
      </label>
    </section>
  );
}

function Confetti() {
  return (
    <div className="confetti-layer" aria-hidden="true">
      {Array.from({ length: 20 }).map((_, index) => (
        <span key={index} style={{ "--i": index }} />
      ))}
    </div>
  );
}
