package berlin.spengler.aftertouch.app

import android.app.Activity
import android.content.Intent
import android.os.Bundle

class AmazonShareActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)

    try {
      if (intent.action != Intent.ACTION_SEND || intent.type != "text/plain") return
      val sharedText = intent.getStringExtra(Intent.EXTRA_TEXT) ?: return
      if (sharedText.isBlank()) return

      // Start Aftertouch's own task without carrying over the sender's document or task flags.
      val forward = Intent(this, MainActivity::class.java).apply {
        action = Intent.ACTION_SEND
        type = "text/plain"
        putExtra(Intent.EXTRA_TEXT, sharedText)
        flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or
          Intent.FLAG_ACTIVITY_SINGLE_TOP
      }
      startActivity(forward)
    } finally {
      finish()
    }
  }
}
