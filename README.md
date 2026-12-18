# Control Horario · Técnico

Web App instalable (PWA) para registrar horarios laborales sin patrón fijo, pensada para técnicos de sonido e iluminación.

## Características
- **Fichaje en vivo** con cronómetro persistente (puedes cerrar la app y volver horas después) y ajuste de hora de entrada.
- **Registro manual** con soporte automático para **turnos nocturnos que cruzan medianoche** (+1 día).
- **Cálculo automático de horas nocturnas** (22:00 – 06:00).
- **Ubicaciones predefinidas** editables + **ubicación manual** opcional (con guardado rápido a la lista).
- **Etiquetas rápidas** (Montaje, Pruebas, Bolo / Show, Desmontaje, Almacén, Viaje) y notas.
- **Historial mensual** con filtros por ubicación o búsqueda, resumen numérico y múltiples turnos el mismo día.
- **Almacenamiento local + sincronización opcional en repositorio privado de GitHub** (`datos.json`), con exportación a **CSV (Excel)**, copia de resumen y **copia de seguridad JSON**.
- **Modo oscuro por defecto** (pensado para no deslumbrar en mesa de sonido/luces) y opción de modo claro.

## Sincronización entre dispositivos (PC + móvil)
1. Crea un repositorio **Private** en GitHub llamado `control-horario-datos` (sin inicializar).
2. En la app, abre **Sitios y Datos → Sincronización entre dispositivos**.
3. Introduce tu usuario, el nombre del repositorio privado (`control-horario-datos`) y tu token personal (con permiso `repo`). El token solo se guarda en tu dispositivo, nunca en el código público.
4. Pulsa **Guardar y sincronizar**. Repite el mismo paso en el móvil.

## Cómo probar en local
```bash
python3 -m http.server 8080
```
Y abrir `http://localhost:8080` en el navegador.

## Publicar en GitHub Pages
1. Sube este repositorio a GitHub.
2. En GitHub: **Settings → Pages → Build and deployment → Deploy from a branch → `main` / `(root)`**.
3. Abre la URL generada desde el móvil y pulsa **Añadir a pantalla de inicio**.
