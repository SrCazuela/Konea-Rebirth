// Esta pantalla heredada solicita el reintento al puente de su versión del cliente.
document.getElementById('retry')?.addEventListener('click', () => {
  void window.focusBuddyDesktop.retry()
})
