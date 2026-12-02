export function formatToE164(rawNumber) {
  if (rawNumber === undefined || rawNumber === null) return null;

  let num = String(rawNumber).trim().replace(/[\s\-()./]/g, "");
  num = num.replace(/^\+/, "");
  if (!num) return null;

  // Celular con codigo de pais: 57 + 10 digitos empezando en 3
  if (/^573\d{9}$/.test(num)) return `+${num}`;

  // Celular colombiano: 10 digitos empezando en 3
  if (/^3\d{9}$/.test(num)) return `+57${num}`;

  // Fijos: no sirven para SMS, pero se clasifican aparte.
  // Formato nuevo (desde 2021): 60 + indicativo + 7 digitos, con o sin 57 delante.
  // Formato viejo: 7 digitos.
  if (/^(57)?60\d{8}$/.test(num) || /^\d{7}$/.test(num)) {
    return { tipo: "fijo", original: rawNumber };
  }

  return null;
}
