-- Consultas para recorrer la base local durante la defensa.
-- Ejecuta una consulta a la vez: copia el bloque que quieras al editor SQL.
-- Puedes cambiar 'oscar.callejas' por otro nombre de usuario que exista.
-- Estos ejemplos solo leen datos; no muestran contraseñas ni tokens de sesión.

-- 1. Cuentas y perfiles: aquí se ve cómo relacionamos ambas tablas por user_id.
SELECT
  p.username AS usuario,
  p.display_name AS nombre,
  u.role AS rol,
  u.status AS estado,
  p.institution AS institucion,
  p.career AS carrera
FROM users AS u
LEFT JOIN profiles AS p ON p.user_id = u.id
ORDER BY p.display_name NULLS LAST
LIMIT 30;

-- 2. Materias de Oscar, con su sección, origen y estado de actividad.
SELECT
  c.name AS asignatura,
  c.code AS codigo,
  c.section AS seccion,
  c.term AS periodo,
  c.source AS origen,
  c.active AS activa
FROM academic_courses AS c
JOIN profiles AS p ON p.user_id = c.user_id
WHERE p.username = 'oscar.callejas'
ORDER BY c.name
LIMIT 30;

-- 3. Pendientes personales: LEFT JOIN conserva los que no tienen materia vinculada.
-- academic_tasks son pendientes personales; tasks contiene tareas colaborativas del chat.
SELECT
  t.title AS pendiente,
  COALESCE(c.name, 'Sin asignatura') AS asignatura,
  t.status AS estado,
  t.priority AS prioridad,
  t.due_at AS entrega
FROM academic_tasks AS t
JOIN profiles AS p ON p.user_id = t.user_id
LEFT JOIN academic_courses AS c ON c.id = t.course_id
WHERE p.username = 'oscar.callejas'
  AND t.status IN ('pending', 'in_progress')
ORDER BY t.due_at NULLS LAST, t.title
LIMIT 30;

-- 4. Conversaciones y participantes. La tabla intermedia permite que un chat tenga varias personas.
SELECT
  c.id,
  COALESCE(c.name, 'Conversacion directa') AS conversacion,
  c.type AS tipo,
  COUNT(cp.user_id) AS participantes,
  STRING_AGG(p.display_name, ', ' ORDER BY p.display_name) AS nombres
FROM chats AS c
LEFT JOIN chat_participants AS cp ON cp.chat_id = c.id
LEFT JOIN profiles AS p ON p.user_id = cp.user_id
GROUP BY c.id, c.name, c.type
ORDER BY c.updated_at DESC
LIMIT 20;

-- 5. Bandeja de solicitudes: el estado pertenece a la solicitud, no al usuario.
SELECT
  r.subject AS asunto,
  p.display_name AS estudiante,
  r.category AS categoria,
  r.urgency AS urgencia,
  r.status AS estado,
  r.created_at AS creada
FROM support_requests AS r
LEFT JOIN profiles AS p ON p.user_id = r.requester_id
ORDER BY r.created_at DESC
LIMIT 30;

-- 6. FocusBuddy: contamos sesiones completadas y sumamos el tiempo registrado.
-- focused_seconds es el tiempo acumulado; no usamos la duración planificada como si se hubiera cumplido.
SELECT
  COALESCE(c.name, 'Sesion libre') AS asignatura,
  s.method AS metodo,
  COUNT(*) AS sesiones_completadas,
  ROUND(SUM(s.focused_seconds) / 60.0, 1) AS minutos_registrados
FROM study_sessions AS s
JOIN profiles AS p ON p.user_id = s.user_id
LEFT JOIN academic_courses AS c ON c.id = s.course_id
WHERE p.username = 'oscar.callejas'
  AND s.status = 'completed'
GROUP BY c.id, c.name, s.method
ORDER BY minutos_registrados DESC
LIMIT 30;

-- 7. Estructura real de una tabla: nombre, tipo, nulabilidad y valor por defecto.
SELECT
  column_name AS columna,
  data_type AS tipo,
  is_nullable AS permite_null,
  column_default AS valor_por_defecto
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'academic_tasks'
ORDER BY ordinal_position;

-- 8. Claves y restricciones que PostgreSQL aplica, incluso fuera de la interfaz de Konea.
-- Una FK protege las relaciones; los permisos para consultar cada recurso se comprueban en la API.
SELECT
  conrelid::regclass::text AS tabla,
  conname AS restriccion,
  CASE contype
    WHEN 'p' THEN 'Clave primaria'
    WHEN 'f' THEN 'Clave foranea'
    WHEN 'u' THEN 'Unicidad'
    WHEN 'c' THEN 'Comprobacion'
  END AS tipo,
  pg_get_constraintdef(oid) AS definicion
FROM pg_constraint
WHERE conrelid IN (
  'public.profiles'::regclass,
  'public.chat_participants'::regclass,
  'public.academic_courses'::regclass,
  'public.academic_tasks'::regclass
)
  AND contype IN ('p', 'f', 'u', 'c')
ORDER BY tabla, tipo, restriccion;
