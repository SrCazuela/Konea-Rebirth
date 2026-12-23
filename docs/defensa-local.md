# Preparar la defensa local de Konea

Esta guía relaciona preguntas de la defensa con explicaciones y bloques reales del
código. Está centrada en la demostración local de Capstone. No cambia la aplicación,
no inicia PostgreSQL, no lee `.env` y no consume una API de IA.

## Abrir la herramienta

Haz doble clic en `iniciar-defensa.bat`, o ejecuta desde la raíz:

```sh
npm run defensa
```

El comando genera `.local/defensa/index.html` y lo abre en el navegador. También
puedes generar el archivo sin abrir ventanas:

```sh
npm run defensa -- --build
```

Solo necesita la versión de Node.js requerida por el proyecto. Los botones de VS
Code necesitan que el editor esté instalado y que su protocolo `vscode://` esté
asociado. Si el navegador pide confirmar la apertura, puedes aceptarla o usar
**Copiar ruta y línea**. Ningún botón ejecuta el código mostrado.

## Cómo estudiar con el mapa

1. Recorre **Ruta de estudio**. Empieza por el arranque local y el recorrido de una
   petición, después estudia autenticación, permisos, datos y pruebas.
2. Lee la pregunta y responde en voz alta antes de revelar la explicación.
3. Abre el código. Explica qué recibe, qué valida, qué consulta o guarda, qué
   devuelve y qué error rechaza. Señala la prueba relacionada cuando exista.
4. Escribe tus propios ejemplos en los apuntes. **Repasado** es una marca personal,
   no una evaluación automática de lo que sabes.
5. En **Preguntas del PDF**, prepara las preguntas que requieren evidencia del
   equipo. El código no demuestra por sí solo entrevistas, participación, fechas,
   retorno económico o decisiones históricas.

Las cinco vistas son código, ruta de estudio, preguntas del PDF, mapa de pruebas y
glosario. La versión inicial reúne 48 temas, 42 preguntas y 215 referencias.

Los apuntes se guardan en el navegador mediante `localStorage`. No se envían a
Konea. No son un respaldo permanente: borrar los datos del navegador puede
eliminarlos, y abrir otra copia del HTML puede utilizar otro almacenamiento local.

## Buscar y abrir un bloque desde terminal

```sh
npm run defensa -- --list
npm run defensa -- --search "contraseñas"
npm run defensa -- --topic seg-hash
npm run defensa -- --open seg-hash
npm run defensa -- --open seg-hash --ref 2
npm run defensa -- --quiz
```

En `--quiz`, responde en voz alta y pulsa Enter para comparar con la guía. Pulsa
`q` para salir. La herramienta no califica respuestas ni usa un modelo de IA.

## Por qué las líneas no quedan fijas

Cada referencia guarda un archivo y un ancla literal única, como la declaración
de una función o el título de una prueba. Al generar el HTML se calcula su línea
actual. Si añades comentarios antes de la función, la referencia se desplaza con
ella. Si borras o renombras el ancla, aparece un aviso y se deshabilita el enlace;
el programa no elige una coincidencia distinta al azar.

Después de editar las fuentes, vuelve a generar la guía. Comprueba el catálogo con:

```sh
npm run defensa:check
```

Este comando ejecuta once pruebas de la herramienta y verifica las referencias.
No ejecuta la suite funcional de Konea. El catálogo está en
`scripts/defense/topics.json`; las anclas deben actualizarse cuando una
refactorización cambie los nombres o los bloques que documentan.

## Distinciones importantes para la defensa

- Las contraseñas usan scrypt con sal; no se descifran al iniciar sesión.
- La cookie lleva un token opaco y PostgreSQL conserva su hash. No se usa JWT.
- `HttpOnly` impide que el JavaScript de la página lea la cookie. No cifra el
  transporte ni todos los datos.
- La demostración local usa HTTP. Los campos normales de PostgreSQL no tienen
  cifrado de aplicación por campo.
- Zod valida valores recibidos. Los roles y la propiedad autorizan operaciones.
- PostgreSQL conserva datos y restricciones; Drizzle construye consultas y
  transacciones. Un volumen de Docker permite persistencia, pero no es un backup.
- El backend es un monolito modular. React y Electron son clientes independientes.
- La sesión de estudio y el progreso se sincronizan por API. El login de web no se
  transfiere automáticamente a Electron.

## Evidencias y sus límites

El registro del **27/11/2026** contiene 493 pruebas aprobadas de la suite global:
442 de API, web, FocusBuddy y AVA, más 51 de utilidades de sincronización documental
y alojamiento. La guía no afirma haber vuelto a ejecutar esa suite completa ni
haber medido cobertura porcentual.

La auditoría de dependencias del **30/11/2026** devolvió cero avisos conocidos,
tanto para ejecución como para el árbol completo. Es una consulta a avisos de
dependencias, no una prueba de ausencia de vulnerabilidades del producto.

El mapa diferencia unitarias, integración, contratos, navegador real y validación
manual. Las pruebas web en Node con `fetch` simulado no son recorridos reales de
la interfaz. Los mocks de Electron tampoco sustituyen probar el instalador en un
equipo real. Lectores de pantalla y dispositivos físicos requieren sus propias
evidencias.

## Añadir un campo durante una demostración

Consulta el tema `nuevo-campo-recorrido`. Antes de cambiarlo, identifica si el campo
es solo visual o se persiste. Para uno persistente, revisa interfaz, contrato de
cliente, esquema Zod, ruta, esquema Drizzle, migración y pruebas. Una migración no
debe ejecutarse sobre una base de uso personal como parte de un ensayo improvisado.

## Referencias del material

- PDF proporcionado: `Preguntas Tipo para Defensa.pdf`, cuatro páginas. Se
  conservaron sus 42 preguntas y su orden, incluida la sección 8 antes de la 7.
- Fuentes del checkout: las referencias muestran ruta, línea recalculada y hash
  del archivo. Incluyen cambios locales sin commit.
- Documentación de la apertura del editor:
  <https://code.visualstudio.com/docs/configure/command-line#_opening-vs-code-with-urls>.
- Documentación del algoritmo utilizado:
  <https://nodejs.org/api/crypto.html#cryptoscryptpassword-salt-keylen-options-callback>.

No se incluyen contraseñas, claves de API ni una copia de la base de datos. Los
ejemplos del catálogo son guías para comprender y señalar el código; no reemplazan
la explicación propia ni la evidencia real del equipo.
