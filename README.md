# LabTrace · Trazabilidad de casos de laboratorio

Monorepo (npm workspaces):

| Carpeta | Stack |
|---|---|
| `backend/` | NestJS · Prisma · Supabase Storage (bucket `casos-fotos`) |
| `frontend/` | React + Vite · CSS Modules |

En uso normal es una **app de escritorio** (`desktop/`, Electron): levanta Nest en un puerto libre de `127.0.0.1` (API en `/api`, frontend compilado en `/`) y lo muestra en su propia ventana.

## 1. Configurar Supabase (una vez)

1. **Base de datos**: copia las cadenas de conexión a `backend/.env` (usa `backend/.env.example` como plantilla).
2. **Storage**: crea el bucket **`casos-fotos`** como *Public* y añade estas políticas en el SQL Editor:

```sql
create policy "casos-fotos: subir" on storage.objects
  for insert to anon with check (bucket_id = 'casos-fotos');
create policy "casos-fotos: leer" on storage.objects
  for select to anon using (bucket_id = 'casos-fotos');
create policy "casos-fotos: borrar" on storage.objects
  for delete to anon using (bucket_id = 'casos-fotos');
```

3. En una base existente, pega `backend/prisma/migrar-remisiones-electronicas.sql` en Supabase → SQL Editor → Run para añadir la clasificación de remisiones y quitar el campo obsoleto de factura. Para crear una base nueva y vacía, ejecuta `backend/prisma/actualizar-base-de-datos.sql`; no ejecutes ese script de creación en una base con datos. Para los abonos, una base existente necesita además `backend/prisma/migrar-abonos.sql`. Los desarrolladores también pueden actualizar el esquema con `npm run db:push` desde la raíz.
4. Administra el catálogo desde la opción **Productos** de la aplicación. El catálogo se almacena en la tabla `Producto`.

## 2. Iniciar

| Cómo | Qué hace |
|---|---|
| **App de escritorio** (Windows) | `npm run desktop:build` genera `desktop/release/LabTrace-Setup-<versión>.exe`. Instala LabTrace con su icono y ventana propia (Electron); no requiere Node.js en el equipo. Las claves de Supabase se piden la primera vez y se guardan en `%APPDATA%\LabTrace\.env`. `npm run desktop:dev` la abre sin empaquetar. |
| `npm run release 1.0.2` | Publica un parche: sube la versión, hace commit, crea la etiqueta `v1.0.2` y la envía. GitHub Actions (`.github/workflows/release.yml`) compila el instalador y lo publica como Release; las apps instaladas lo detectan al abrirse (`desktop/updater.cjs`, electron-updater) y preguntan «Actualizar ahora» / «En otro momento». |
| `npm run dev` | Modo desarrollo con recarga automática: API en :3000, web en http://127.0.0.1:5173 (se abre sola). Usa las claves de `backend/.env`. |

Requisito para desarrollar o generar el instalador: Node.js 18 o superior. El equipo donde se instala la app no necesita Node.js.

### Qué hay en el menú

| Opción | Para qué sirve |
|---|---|
| Resumen / Panel de casos | Casos en tarjetas; editar, archivar/restaurar, fotos, remisiones del caso. **Respaldo en Excel** en el Resumen. |
| Alertas de entrega | Casos sin finalizar vencidos, para hoy o que vencen en 3 días (con contador en el menú). |
| Remisiones | Crear, ver el detalle, **corregir tipo y número**, anular y eliminar las anuladas. **Guardar** (Excel) e **Imprimir** son botones distintos. Las cuentas de cobro y las electrónicas se ven por separado (clic en el encabezado «N°») y se ordenan con un clic en «Fecha». |
| Cuenta de estado | Total del mes por cliente (sin remisiones anuladas). Al abrir un cliente se ven sus remisiones: se marca cuáles están pagadas y se guarda con «Confirmar remisiones». Hay filtros por mes, cliente y estado de pago. |
| Clientes | Crear, editar, eliminar (si no tiene casos) y aviso de «posible duplicado». Un caso nuevo con el nombre de un cliente existente reutiliza ese cliente. |
| Productos | Lista de precios con categorías, **Exportar** e **Importar** Excel (Código, Categoría, Descripción, Valor). |

Todas las tablas se desplazan dentro de su propio panel (el encabezado queda fijo): no hay que bajar la página.

## 3. API (prefijo `/api`)

La aplicación es de un solo usuario (el dueño): no hay inicio de sesión y el servidor solo escucha en `127.0.0.1`.

| Método | Ruta | Descripción |
|---|---|---|
| GET | `/api/cases/alertas` | Casos vencidos / para hoy / próximos |
| PATCH | `/api/cases/:id` | Edita título, paciente, cliente y fechas |
| PATCH | `/api/cases/:id/archivar` · `/restaurar` | Archiva o restaura un caso |
| DELETE | `/api/cases/imagenes/:id` | Elimina una foto (registro y archivo) |
| GET/POST/PATCH/DELETE | `/api/clientes` | Gestión de clientes |
| PATCH | `/api/remisiones/:id` | Corrige tipo, número, fecha, orden, nombres impresos y productos de una remisión |
| GET | `/api/cuentas-cobro?anio=&mes=` | Cuentas por cliente · PATCH `/:clienteId/:anio/:mes/pagos` con `{ pagadas: [ids] }` (guarda cuáles remisiones del mes quedan pagadas) |
| GET | `/api/productos/exportar` · POST `/api/productos/importar` | Lista de precios en Excel |
| GET | `/api/respaldo/excel` | Respaldo completo en Excel |
| GET | `/api/cases?search=texto&archivados=1` | Busca por código, título, cliente o ID (los archivados solo con `archivados=1`) |
| GET | `/api/cases/stats` | Totales del dashboard |
| GET | `/api/cases/clientes` | Lista de clientes registrados para reutilizarlos en nuevos casos |
| GET | `/api/cases/:id` | Caso con su línea de tiempo |
| POST | `/api/cases` | `multipart/form-data`: `codigo`, `clienteId?` o `clienteNombre`, `pacienteNombre`, `doctorNombre`, `descripcion`, `fechaEntregaEstimada?`, `fotos[]?` |
| POST | `/api/cases/:id/seguimiento` | `multipart/form-data`: `descripcion`, `tipo?`, `estado?`, `fotos[]?` |
| PATCH | `/api/cases/:id/seguimiento/:seguimientoId` | `multipart/form-data`: `tipo?`, `descripcion?`, `fechaEntregaEstimada?` (vacía la quita), `fotos[]?` (se suman). El caso toma el estado y la entrega del seguimiento más reciente |
| DELETE | `/api/cases/:id` | Elimina el caso y sus seguimientos e imágenes asociados en la base de datos |
| GET | `/api/productos` | Lista de precios activa (código, categoría, descripción, valor) |
| GET | `/api/productos/admin` | Catálogo completo, incluidos los productos inactivos |
| POST | `/api/productos` | Crea un producto (`codigo`, `categoria`, `descripcion`, `valor`) |
| PATCH | `/api/productos/:id` | Actualiza un producto o su indicador `activo` |
| GET | `/api/remisiones` | Remisiones emitidas, con caso, cliente, líneas y total |
| GET | `/api/remisiones/siguiente-numero?tipo=NORMAL` | Sugiere el número siguiente de la serie solicitada (`NORMAL` o `ELECTRONICA`), o `null` para iniciar esa serie |
| GET | `/api/remisiones/:id` | Una remisión |
| POST | `/api/remisiones` | JSON: `tipo?` (`NORMAL` o `ELECTRONICA`), `numero?`, `casoId`, `fecha?`, `noOrden?`, `items[]` (`productoId`, `cantidad`; máx. 8 productos distintos) |
| GET | `/api/remisiones/:id/excel` | Descarga la remisión en Excel con el formato del laboratorio |
| PATCH | `/api/remisiones/:id/anular` | Anula la remisión sin liberar su número |
| DELETE | `/api/remisiones/:id` | Elimina una remisión ya anulada (su número queda libre) |

Los códigos de caso nuevos tienen el formato `CASO-2026-A7K3Q` (año + 5 letras y números). La tabla `Cliente` guarda los clientes vinculados a sus casos; el formulario permite seleccionar uno previo o registrar uno nuevo. El resumen muestra los últimos tres casos y el Panel de casos ofrece búsqueda, filtro por fecha, página de 9/18/36 casos y eliminación confirmada. Aplica los cambios de esquema con `npm run db:push` desde la raíz.

### Remisiones

La opción **Remisiones** del menú lateral permite elegir un caso existente, indicar la cantidad de cada producto de la lista de precios y generar la remisión en Excel (`backend/templates/remision.xlsx`: logos, firma y formato del laboratorio). El precio de cada línea se toma de la lista y queda guardado en la remisión, por lo que cambios posteriores de precios no alteran las ya emitidas.

- Hay dos series independientes: **Normal** conserva la secuencia existente y **Electrónica** usa el formato `FE-<número>`. En cada serie, la primera remisión requiere un número manual; las siguientes sugieren el máximo de esa serie más uno. Los números son únicos dentro de cada serie y las remisiones anuladas conservan su número.
- Una remisión admite hasta 8 productos distintos (las filas del formato).
- «No. de orden» es opcional; si se deja vacío se usa el código del caso.
- El valor en letras se calcula en el servidor (`backend/src/remisiones/numero-letras.ts`).
- Un caso asociado a remisiones, incluidas las anuladas, no se puede eliminar.
- **Corregir** una remisión permite cambiar tipo, número, fecha, no. de orden, nombres impresos, productos y cantidades. Los números deben ser únicos dentro de cada serie. Los productos que ya estaban conservan su precio original; los nuevos toman el precio vigente. Una anulada no se edita.
- La remisión guarda una copia del nombre del doctor y del paciente al emitirse: si después se edita el cliente, las remisiones ya emitidas no cambian.
- Los productos se crean y mantienen desde **Productos**; no se necesita un seed de catálogo.

## 4. Estructura

```
desktop/{main.cjs,preload.cjs,setup.html,updater.cjs,update.html}   App de escritorio: levanta el servidor en un puerto libre, lo muestra en una ventana y se actualiza sola
desktop/{build.mjs,release.mjs} · .github/workflows/release.yml   Instalador y publicación de versiones
backend/src/{cases,clientes,remisiones,cuentas-cobro,productos,respaldo,prisma,supabase,common} API
backend/prisma/   Esquema y SQL para crear o migrar la base · backend/templates/remision.xlsx   Formato de la remisión
frontend/src/{services,controllers,views}   Servicio → controlador (hook) → vista
```

## Instalacion
Ver `INSTRUCCIONES.md`.

### Instalar la app en otra PC sin la alerta de Windows (SmartScreen)
El instalador no está firmado, así que Windows avisa cuando se descarga con el navegador (marca «descargado de internet»). Abre PowerShell (sin administrador) y ejecuta:

```powershell
irm https://github.com/Mattrux56/EdwinDental/releases/latest/download/instalar.ps1 | iex
```

Descarga el último instalador sin esa marca y lo ejecuta. Si ya lo bajaste con el navegador: clic derecho en el `.exe` → Propiedades → marcar «Desbloquear», o `Unblock-File .\LabTrace-Setup-*.exe`.
