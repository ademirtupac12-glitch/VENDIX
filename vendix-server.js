// ============================================================
// VENDIX — Backend de pagos con Culqi
// Node.js + Express
//
// Instalar: npm install express culqi-node cors dotenv
// Ejecutar: node server.js
// ============================================================

require('dotenv').config();
const express = require('express');
const cors    = require('cors');
const app     = express();

app.use(cors());
app.use(express.json());
const path = require('path');
app.use(express.static(path.join(__dirname)));

app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
app.get('/app', (req, res) => res.sendFile(path.join(__dirname, 'app.html')));
app.get('/pagos', (req, res) => res.sendFile(path.join(__dirname, 'pagos.html')));
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'admin.html')));

// ── CULQI CONFIG ──
// Nunca expongas estas llaves en el frontend
const CULQI_SECRET_KEY  = process.env.CULQI_SECRET_KEY  || 'sk_test_xxxxxxxxxxxxxxxxx';
const CULQI_PUBLIC_KEY  = process.env.CULQI_PUBLIC_KEY  || 'pk_test_xxxxxxxxxxxxxxxxx';
const CULQI_RSA_ID      = process.env.CULQI_RSA_ID      || '';
const CULQI_RSA_KEY     = process.env.CULQI_RSA_KEY     || '';

// ── SUPABASE ADMIN (service_role — solo en backend, NUNCA en frontend) ──
// Instalar: npm install @supabase/supabase-js
const { createClient } = require('@supabase/supabase-js');
const SUPABASE_URL         = process.env.SUPABASE_URL || '';
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || '';
let supabaseAdmin = null;
if (SUPABASE_URL && SUPABASE_SERVICE_KEY) {
  supabaseAdmin = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
}

// ── ADMIN AUTH (password compartida simple — suficiente para 1 dueño) ──
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'cambia-esto-1234';

function requireAdmin(req, res, next) {
  const key = req.headers['x-admin-key'];
  if (!key || key !== ADMIN_PASSWORD) {
    return res.status(401).json({ error: 'No autorizado' });
  }
  next();
}

// ── Inicializar SDK de Culqi ──
// npm install culqi-node
let Culqi;
try {
  Culqi = require('culqi-node');
  Culqi.init(CULQI_SECRET_KEY, CULQI_PUBLIC_KEY, CULQI_RSA_ID, CULQI_RSA_KEY);
} catch(e) {
  console.log('culqi-node no instalado. Instala con: npm install culqi-node');
}

// ════════════════════════════════════════════════════════════
// RUTAS
// ════════════════════════════════════════════════════════════

// ── Health check ──
app.get('/health', (req, res) => {
  res.json({ status: 'ok', service: 'Vendix Payments' });
});

// ── CREAR CARGO (pago único o primer mes) ──
app.post('/api/charge', async (req, res) => {
  try {
    const { token_id, email, amount, description, plan_id } = req.body;

    if (!token_id || !email || !amount) {
      return res.status(400).json({ error: 'Faltan parámetros: token_id, email, amount' });
    }

    // 1. Crear cargo con Culqi
    const charge = await Culqi.charges.create({
      amount:       amount * 100,   // en centavos (79 soles = 7900)
      currency_code:'PEN',
      email:        email,
      source_id:    token_id,
      description:  description || 'Vendix — Plan Básico',
      metadata: {
        plan_id:    plan_id || 'basic',
        service:    'vendix',
      }
    });

    // 2. Si el pago fue exitoso, activar suscripción en tu DB
    if (charge.outcome?.type === 'venta_exitosa') {
      // Aquí actualizas tu base de datos Supabase
      // await supabase.from('stores').update({plan:'basic', subscribed:true}).eq('user_id', user_id)
      return res.json({
        success: true,
        charge_id: charge.id,
        message: 'Pago procesado correctamente'
      });
    } else {
      return res.status(400).json({
        success: false,
        error: charge.user_message || 'El pago no fue procesado'
      });
    }

  } catch (error) {
    console.error('Error en cargo:', error);
    return res.status(500).json({
      success: false,
      error: error.user_message || error.message || 'Error procesando el pago'
    });
  }
});

// ── CREAR SUSCRIPCIÓN (cobro mensual automático) ──
app.post('/api/subscription', async (req, res) => {
  try {
    const { token_id, email, name, plan_id } = req.body;

    if (!token_id || !email) {
      return res.status(400).json({ error: 'Faltan parámetros' });
    }

    // 1. Crear cliente en Culqi
    const customer = await Culqi.customers.create({
      email:        email,
      first_name:   name?.split(' ')[0] || 'Cliente',
      last_name:    name?.split(' ').slice(1).join(' ') || 'Vendix',
      phone_number: '51999999999',
      address:      'Lima, Peru',
      address_city: 'Lima',
      country_code: 'PE',
    });

    // 2. Crear tarjeta (card) para el cliente
    const card = await Culqi.cards.create({
      customer_id: customer.id,
      token_id:    token_id,
    });

    // 3. Planes — estos los creas una sola vez desde Culqi Panel
    // Plan IDs de ejemplo (créalos en culqi.com/panel):
    const planIds = {
      basic: process.env.CULQI_PLAN_BASIC || 'pln_test_xxxxxxxxxxxxxxxxx',
      pro:   process.env.CULQI_PLAN_PRO   || 'pln_test_xxxxxxxxxxxxxxxxx',
    };

    // 4. Crear suscripción
    const subscription = await Culqi.subscriptions.create({
      card_id: card.id,
      plan_id: planIds[plan_id] || planIds.basic,
    });

    // 5. Guardar en tu base de datos
    // await supabase.from('stores').update({
    //   plan: plan_id,
    //   culqi_customer_id: customer.id,
    //   culqi_subscription_id: subscription.id,
    //   subscribed: true,
    //   subscribed_at: new Date().toISOString(),
    // }).eq('user_id', user_id);

    return res.json({
      success: true,
      subscription_id: subscription.id,
      customer_id: customer.id,
      message: 'Suscripción creada correctamente'
    });

  } catch (error) {
    console.error('Error en suscripción:', error);
    return res.status(500).json({
      success: false,
      error: error.user_message || error.message || 'Error creando suscripción'
    });
  }
});

// ── CANCELAR SUSCRIPCIÓN ──
app.post('/api/subscription/cancel', async (req, res) => {
  try {
    const { subscription_id } = req.body;
    await Culqi.subscriptions.delete(subscription_id);
    // await supabase.from('stores').update({plan:'trial', subscribed:false}).eq(...)
    res.json({ success: true, message: 'Suscripción cancelada' });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// ── WEBHOOK (Culqi notifica cobros automáticos) ──
app.post('/api/webhook/culqi', (req, res) => {
  const event = req.body;
  console.log('Webhook Culqi:', event.type, event.data?.object?.id);

  switch(event.type) {
    case 'charge.succeeded':
      // Cobro exitoso — marcar como pagado en DB
      console.log('✅ Cobro exitoso:', event.data.object.id);
      break;
    case 'charge.failed':
      // Cobro fallido — notificar al cliente
      console.log('❌ Cobro fallido:', event.data.object.id);
      break;
    case 'subscription.canceled':
      // Suscripción cancelada
      console.log('🔴 Suscripción cancelada:', event.data.object.id);
      break;
  }

  res.json({ received: true });
});

// ── VERIFICAR ESTADO DE SUSCRIPCIÓN ──
app.get('/api/subscription/status/:user_id', async (req, res) => {
  try {
    // Consultar en tu Supabase el estado
    // const { data } = await supabase.from('stores').select('plan,subscribed').eq('user_id', req.params.user_id).single();
    // res.json(data);

    // Mock response
    res.json({ plan: 'basic', subscribed: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ════════════════════════════════════════════════════════════
// ADMIN PANEL — endpoints protegidos
// ════════════════════════════════════════════════════════════

// ── LOGIN ADMIN ──
app.post('/api/admin/login', (req, res) => {
  const { password } = req.body;
  if (password === ADMIN_PASSWORD) {
    return res.json({ success: true, key: ADMIN_PASSWORD });
  }
  return res.status(401).json({ success: false, error: 'Contraseña incorrecta' });
});

// ── MÉTRICAS GENERALES ──
app.get('/api/admin/stats', requireAdmin, async (req, res) => {
  if (!supabaseAdmin) return res.status(503).json({ error: 'Supabase no configurado todavía' });
  try {
    const { data: stores }   = await supabaseAdmin.from('stores').select('*');
    const { data: sales }    = await supabaseAdmin.from('sales').select('total, created_at');

    const totalClients = stores?.length || 0;
    const paidClients   = stores?.filter(s => s.plan === 'basic' || s.plan === 'pro').length || 0;
    const trialClients  = stores?.filter(s => s.plan === 'trial').length || 0;
    const mrr = stores?.reduce((acc, s) => {
      if (s.plan === 'basic') return acc + 79;
      if (s.plan === 'pro')   return acc + 149;
      return acc;
    }, 0) || 0;

    const today = new Date().toISOString().split('T')[0];
    const salesToday = sales?.filter(s => s.created_at?.startsWith(today)) || [];
    const totalSalesVolume = sales?.reduce((acc, s) => acc + Number(s.total), 0) || 0;

    res.json({
      totalClients,
      paidClients,
      trialClients,
      mrr,
      salesTodayCount: salesToday.length,
      totalSalesVolume: totalSalesVolume.toFixed(2),
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ── LISTA DE TODOS LOS CLIENTES (con métricas por negocio) ──
app.get('/api/admin/stores', requireAdmin, async (req, res) => {
  if (!supabaseAdmin) return res.status(503).json({ error: 'Supabase no configurado todavía' });
  try {
    const { data: stores, error } = await supabaseAdmin
      .from('stores')
      .select('*')
      .order('created_at', { ascending: false });
    if (error) throw error;

    // Para cada tienda, traer su conteo de productos y ventas totales
    const enriched = await Promise.all((stores || []).map(async (store) => {
      const { count: productCount } = await supabaseAdmin
        .from('products').select('*', { count: 'exact', head: true })
        .eq('user_id', store.user_id);

      const { data: storeSales } = await supabaseAdmin
        .from('sales').select('total, created_at')
        .eq('user_id', store.user_id);

      const totalRevenue = storeSales?.reduce((a, s) => a + Number(s.total), 0) || 0;
      const lastSale = storeSales?.length
        ? storeSales.sort((a,b) => new Date(b.created_at) - new Date(a.created_at))[0].created_at
        : null;

      return {
        ...store,
        product_count: productCount || 0,
        total_sales_count: storeSales?.length || 0,
        total_revenue: totalRevenue.toFixed(2),
        last_activity: lastSale,
      };
    }));

    res.json(enriched);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ── DETALLE DE UN CLIENTE ESPECÍFICO ──
app.get('/api/admin/stores/:user_id', requireAdmin, async (req, res) => {
  if (!supabaseAdmin) return res.status(503).json({ error: 'Supabase no configurado todavía' });
  try {
    const { user_id } = req.params;
    const { data: store }    = await supabaseAdmin.from('stores').select('*').eq('user_id', user_id).single();
    const { data: products } = await supabaseAdmin.from('products').select('*').eq('user_id', user_id);
    const { data: sales }    = await supabaseAdmin.from('sales').select('*').eq('user_id', user_id).order('created_at', { ascending: false }).limit(50);
    res.json({ store, products, sales });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ── CAMBIAR PLAN MANUALMENTE (soporte / cortesía) ──
app.post('/api/admin/stores/:user_id/plan', requireAdmin, async (req, res) => {
  if (!supabaseAdmin) return res.status(503).json({ error: 'Supabase no configurado todavía' });
  try {
    const { user_id } = req.params;
    const { plan } = req.body;
    if (!['trial','basic','pro','suspended'].includes(plan)) {
      return res.status(400).json({ error: 'Plan inválido' });
    }
    const { error } = await supabaseAdmin.from('stores').update({ plan }).eq('user_id', user_id);
    if (error) throw error;
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});


const PORT = process.env.PORT || 3001;
app.listen(PORT, () => {
  console.log(`
╔══════════════════════════════════════╗
║   Vendix Payments Server             ║
║   Puerto: ${PORT}                       ║
║   Estado: ✅ Corriendo               ║
╚══════════════════════════════════════╝

Endpoints disponibles:
  POST /api/charge              → Cargo único
  POST /api/subscription        → Crear suscripción mensual
  POST /api/subscription/cancel → Cancelar suscripción
  POST /api/webhook/culqi       → Webhooks de Culqi
  GET  /api/subscription/status/:id → Estado

  Admin panel:
  POST /api/admin/login                  → Login admin
  GET  /api/admin/stats                  → Métricas generales
  GET  /api/admin/stores                 → Lista de todos los clientes
  GET  /api/admin/stores/:user_id        → Detalle de un cliente
  POST /api/admin/stores/:user_id/plan   → Cambiar plan manualmente

Recuerda configurar tu .env con:
  CULQI_SECRET_KEY=sk_live_...
  CULQI_PUBLIC_KEY=pk_live_...
  CULQI_PLAN_BASIC=pln_live_...
  SUPABASE_URL=https://xxx.supabase.co
  SUPABASE_SERVICE_KEY=eyJ...
  ADMIN_PASSWORD=tu-clave-segura
  `);
});
