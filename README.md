# Vencimientos GLC — v1

PWA personal para llevar los vencimientos y pagos del mes (tarjetas, servicios, impuestos, etc.) y la liquidez.
Funciona en PC y celular, se instala como app y los datos viven en Supabase.

## Qué hace esta versión

- **Cuentas:** cada tarjeta, servicio o impuesto se carga una sola vez, con su día de vencimiento, su monto estimado, el medio de pago y si tiene débito automático.
- **El mes se genera solo:** al abrir la app se crean los vencimientos del mes en curso. El monto de cada uno es el del mes anterior; si no hay, se usa el estimado. Si un día no existe en el mes (por ejemplo, el 31 en febrero), se usa el último día.
- **Pagar con un toque:** el botón "Pagar" lo marca pagado con la fecha de hoy. Tocándolo de nuevo se deshace.
- **Editar:** al tocar un vencimiento podés cambiar el monto, la fecha, el estado y las notas, o quitarlo de ese mes. Los montos se escriben como quieras: `485.320,50`, `485320` o `$ 485.320`.
- **Débitos automáticos:** cuando pasa la fecha, se marcan solos como "debitado".
- **Liquidez:** saldos de bancos, efectivo y billeteras. Arriba se ve *Falta pagar*, *Pagado*, *Liquidez* y *Queda*.
- **Meses:** con ‹ › se navega. Un mes futuro se genera con un botón.

Quedan para las próximas etapas: notificaciones push, adjuntar comprobantes ("Compartir → app") y la lectura automática de mails y de la carpeta de Drive.

---

## Puesta en marcha (una sola vez, unos 20 minutos)

### 1. Crear el proyecto en Supabase
1. Entrá a https://supabase.com y creá una cuenta (podés entrar con GitHub) y un **New project**. Como región elegí **São Paulo**, que es la más cercana. Guardá la contraseña de la base que te pide.
2. En el menú de la izquierda, abrí **SQL Editor**, pegá todo el contenido de `supabase/schema.sql` y apretá **Run**. Tiene que terminar sin errores.

### 2. Crear tu usuario y cerrar el registro
1. Andá a **Authentication → Users → Add user → Create new user** y cargá tu email y una contraseña. Si aparece la opción *Auto Confirm User*, tildala.
2. En la configuración de Authentication (*Sign In / Providers*), **desactivá "Allow new users to sign up"**. Así nadie más puede crearse un usuario en tu app.

### 3. Conectar la app con Supabase
1. En **Project Settings → API Keys**, copiá la **Publishable key**. En proyectos más viejos se llama *anon public*.
2. En **Project Settings → Data API** (o *API*), copiá la **Project URL**.
3. Pegá las dos en `config.js`:
   ```js
   export const SUPABASE_URL = 'https://xxxxxxxx.supabase.co';
   export const SUPABASE_KEY = 'sb_publishable_...';
   ```
   Esta clave puede estar en un repositorio público: no da acceso a nada sin tu usuario y contraseña. **Nunca** pongas en la app la *secret key* ni la *service_role key*.

### 4. Publicar en GitHub Pages
1. Creá un repositorio **público** nuevo (por ejemplo `vencimientos`) y subí todos los archivos de esta carpeta tal cual, con `index.html` en la raíz.
2. En el repo, andá a **Settings → Pages → Build and deployment → Source: Deploy from a branch**, elegí **Branch: `main` / `(root)`** y guardá.
3. Al minuto, la app queda en `https://TU-USUARIO.github.io/vencimientos/`.

### 5. Instalarla
- **Android (Chrome):** abrí la dirección, entrá, y en el menú ⋮ elegí **Agregar a pantalla principal / Instalar app**.
- **Windows (Chrome o Edge):** usá el ícono de instalar que aparece en la barra de direcciones.

---

## Primer uso

1. En **Cuentas**, cargá cada tarjeta, servicio e impuesto. Se suman solos al mes en curso.
2. En **Liquidez**, cargá tus saldos.
3. Listo: cada mes, al abrir la app, el mes nuevo ya está armado. Solo corregís los montos que cambiaron y vas tocando "Pagar".

## Para actualizar la app

Editá los archivos y subilos al repo: GitHub Pages publica solo. La app siempre busca primero la versión nueva, así que el cambio se ve al reabrirla.

## Estructura

```
index.html            interfaz
styles.css            estilos (claro y oscuro automáticos)
app.js                lógica
config.js             URL y clave pública de Supabase
manifest.json, sw.js  instalación como app y funcionamiento sin conexión
icons/                íconos
supabase/schema.sql   tablas, seguridad (RLS) y funciones generar_mes / actualizar_debitos
```
