export const SMS_LIMIT = 160;

const MONTHS = {
  enero: "01",
  febrero: "02",
  marzo: "03",
  abril: "04",
  mayo: "05",
  junio: "06",
  julio: "07",
  agosto: "08",
  septiembre: "09",
  octubre: "10",
  noviembre: "11",
  diciembre: "12",
};

export function buildSmsMessage(cycle) {
  if (!cycle || cycle.pendiente) return "";

  const fechaMaxima = toShortDate(cycle.fechaMaxima);

  return `Acueducto La Acuarela: Pague antes de ${fechaMaxima} para evitar suspension. Pague aqui: https://acueductolaacuarela.com/pago-factura`;
}

// "martes 12 de mayo de 2026" -> { day: 12, month: 5, year: 2026 }
function parseSpanishDate(dateText) {
  const match = String(dateText || "").match(
    /(\d{1,2}) de ([a-záéíóú]+) de (\d{4})/i
  );
  if (!match) return null;

  const [, day, monthName, year] = match;
  const month = MONTHS[monthName.toLowerCase()];
  if (!month) return null;

  const d = Number(day);
  const m = Number(month);
  const y = Number(year);
  const date = new Date(y, m - 1, d);
  // Rechaza fechas imposibles como "31 de febrero".
  if (date.getMonth() !== m - 1 || date.getDate() !== d) return null;

  return { day: d, month: m, year: y, date };
}

function toShortDate(dateText) {
  const parsed = parseSpanishDate(dateText);
  if (!parsed) return dateText;

  return `${String(parsed.day).padStart(2, "0")}/${String(parsed.month).padStart(2, "0")}/${parsed.year}`;
}

// Devuelve el motivo por el que el ciclo NO se puede enviar, o null si esta bien.
// Evita mandar "Pague antes de 12/05/2026" cuando esa fecha ya paso.
export function cycleDateProblem(cycle, today = new Date()) {
  if (!cycle || cycle.pendiente) return null;

  const parsed = parseSpanishDate(cycle.fechaMaxima);
  if (!parsed) {
    return `La fecha del ${cycle.name} no se reconoce. Usa el formato "martes 12 de mayo de 2026".`;
  }

  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  if (parsed.date < startOfToday) {
    return `La fecha maxima del ${cycle.name} (${toShortDate(cycle.fechaMaxima)}) ya paso. Editala antes de enviar.`;
  }

  return null;
}
