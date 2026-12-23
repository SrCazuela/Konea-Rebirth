const path = require('node:path')
const { FUSE_POLICY } = require('./fuse-policy.cjs')

// Después de empaquetar fijamos los fuses previstos sobre el ejecutable real de Electron.
module.exports = async function hardenPackagedElectron(context) {
  const { FuseV1Options, FuseVersion, flipFuses } =
    await import('@electron/fuses')
  // La extensión depende de la plataforma que se está empaquetando, no de la máquina que ejecuta el script.
  const extension = {
    darwin: '.app',
    mas: '.app',
    win32: '.exe',
    linux: '',
  }[context.electronPlatformName]
  if (extension === undefined) {
    throw new Error(
      `Plataforma Electron no compatible: ${context.electronPlatformName}`,
    )
  }

  const executableName = context.packager.appInfo.productFilename
  const executablePath = path.join(
    context.appOutDir,
    `${executableName}${extension}`,
  )
  const config = {
    version: FuseVersion.V1,
    strictlyRequireAllFuses: true,
  }

  // Una opción desconocida hace fallar el proceso para no publicar un endurecimiento incompleto.
  for (const [name, state] of Object.entries(FUSE_POLICY)) {
    const fuse = FuseV1Options[name]
    if (typeof fuse !== 'number') {
      throw new Error(`@electron/fuses no reconoce ${name}.`)
    }
    config[fuse] = state
  }

  await flipFuses(executablePath, config)
}
