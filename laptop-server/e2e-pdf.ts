/** Prints a small HTML page to PDF with the app's own renderer (needs Chrome/Chromium: CHROME_PATH). */
import { renderHtmlToPdf } from '@/lib/documents/browser-pdf';

async function main() {
  const html = '<html><body style="font-family:sans-serif"><h1>MailFlow e2e</h1><p>Signed document test, नमस्ते.</p></body></html>';
  const pdf = await renderHtmlToPdf(html, { footerLabel: 'e2e' });
  if (pdf.subarray(0, 5).toString() !== '%PDF-' || pdf.length < 1000) throw new Error(`not a PDF (${pdf.length} bytes)`);
  console.log(`PDF ok, ${pdf.length} bytes`);
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error('PDF FAILED:', err instanceof Error ? err.message : err);
    process.exit(1);
  },
);
