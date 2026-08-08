const express = require('express');
const cors = require('cors');
const { MercadoPagoConfig, Preference, Payment } = require('mercadopago');
const admin = require('firebase-admin');
const { GoogleGenAI } = require('@google/genai');
const rateLimit = require('express-rate-limit');
require('dotenv').config();

const app = express();
app.use(cors());
app.use(express.json());

// 1. Inicializar Firebase Admin usando la llave de servicio
try {
  // Asegúrate de que el archivo serviceAccountKey.json esté en la misma carpeta (backend/)
  const serviceAccount = require('./serviceAccountKey.json');
  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount)
  });
  console.log("🔥 Conectado a Firebase exitosamente");
} catch (error) {
  console.error("⚠️  Falta el archivo serviceAccountKey.json o es inválido. Las órdenes no se guardarán en la nube.");
}

const db = admin.apps.length ? admin.firestore() : null;

// 2. Inicializa Mercado Pago
const client = new MercadoPagoConfig({
  accessToken: process.env.MP_ACCESS_TOKEN,
  options: { timeout: 5000 }
});

// Endpoint básico para confirmar que el servidor funciona
app.get('/', (req, res) => {
  res.send('El servidor backend de Gran Retto está corriendo 🏃‍♂️');
});

// Endpoint para crear la preferencia
app.post('/createPreference', async (req, res) => {
  try {
    const { items, orderId, payer } = req.body;

    const preference = new Preference(client);

    // Cambia estas URLs por la URL real de tu página web (ej. GitHub Pages, Vercel, o Firebase Hosting)
    // Para probar localmente mientras desarrollas, puedes dejar el localhost u origen
    const originUrl = req.headers.origin || "http://localhost:3000";

    // La URL de webhook será la URL pública que te dé Render una vez publicado (ej. https://tu-app.onrender.com/webhook)
    const webhookUrl = process.env.WEBHOOK_URL || "https://tuservidor.com/webhook";

    const result = await preference.create({
      body: {
        items: items,
        payer: payer,
        external_reference: orderId,
        back_urls: {
          success: `${originUrl}/grweb.html?status=success`,
          failure: `${originUrl}/grweb.html?status=failure`,
          pending: `${originUrl}/grweb.html?status=pending`
        },
        auto_return: "approved",
        notification_url: webhookUrl
      }
    });

    res.status(200).json({ id: result.id, init_point: result.init_point });
  } catch (error) {
    console.error("Error al crear preferencia:", error);
    res.status(500).json({ error: error.message });
  }
});

// Endpoint Webhook IPN
app.post('/webhook', async (req, res) => {
  try {
    const paymentId = req.query['data.id'] || (req.body.data && req.body.data.id);
    const eventType = req.query.type || req.body.type;

    if (eventType === "payment" && paymentId) {
      const payment = new Payment(client);
      const paymentInfo = await payment.get({ id: paymentId });

      if (paymentInfo.status === "approved") {
        const orderId = paymentInfo.external_reference;
        console.log(`✅ Pago aprobado para la orden: ${orderId}`);

        // Actualizar Firebase
        if (orderId && db) {
          const updateData = {};
          updateData[orderId] = {
            status: "PAGADO Y CONFIRMADO",
            paymentId: paymentId,
            paidAt: admin.firestore.FieldValue.serverTimestamp()
          };
          await db.collection("grdata").doc("grOrders").set(updateData, { merge: true });
          console.log(`💾 Orden ${orderId} guardada en Firebase`);
        }
      }
    }
    res.status(200).send("OK");
  } catch (error) {
    console.error("Error en webhook:", error);
    res.status(500).send("Error");
  }
});

// --- AI Chatbot Route ---
const chatLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutos
  max: 10, // Limita cada IP a 10 preguntas por cada 15 minutos
  message: { reply: "Has alcanzado el límite de preguntas. Por favor intenta más tarde." },
  standardHeaders: true,
  legacyHeaders: false,
});

app.post('/api/chat', chatLimiter, async (req, res) => {
  try {
    const { message, context } = req.body;
    if (!process.env.GEMINI_API_KEY) {
      return res.json({ reply: "El asistente está en mantenimiento (API Key faltante)." });
    }

    const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
    const eventsText = context ? JSON.stringify(context, null, 2) : 'Sin información de eventos cargada.';
    
    const systemPrompt = `Eres "Gretto", el asistente virtual OFICIAL de "Gran Retto", una empresa de eventos deportivos (natación, aguas abiertas, triatlón, etc). 
Tu misión es responder de forma breve, amable y motivadora a las preguntas de los competidores.
REGLAS DE SEGURIDAD ESTRICTAS:
1. NUNCA inventes precios, fechas o locaciones. Usa estrictamente la información pública que se te provee abajo.
2. NUNCA menciones correos de empleados, bases de datos o información confidencial.
3. Si te preguntan sobre cancelar inscripciones o problemas con pagos, diles que envíen un correo a contacto@granretto.com
4. Responde en español de forma concisa (máximo 3 oraciones cortas si es posible).
5. Eres un bot público. Protege la identidad de la empresa.

INFORMACIÓN PÚBLICA DE EVENTOS DISPONIBLES:
${eventsText}`;

    const response = await ai.models.generateContent({
      model: 'gemini-3.5-flash',
      contents: message,
      config: {
        systemInstruction: systemPrompt,
        temperature: 0.2
      }
    });

    res.json({ reply: response.text });
  } catch (err) {
    console.error("AI Error:", err);
    res.json({ reply: "Tengo un pequeño problema procesando tu mensaje. Intenta de nuevo." });
  }
});

const PORT = process.env.PORT || 8080;
app.listen(PORT, () => {
  console.log(`🚀 Servidor backend escuchando en el puerto ${PORT}`);
});
