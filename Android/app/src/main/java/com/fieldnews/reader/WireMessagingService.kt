package com.fieldnews.reader

import android.Manifest
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.content.edit
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import org.json.JSONObject
import java.time.Duration
import java.time.Instant
import java.time.ZoneId

class WireMessagingService : FirebaseMessagingService() {
    override fun onNewToken(token: String) {
        // Read the current token from the SDK in the job. No token in job extras or logs.
        DevicePush.schedule(this)
    }

    override fun onMessageReceived(message: RemoteMessage) {
        if (!DevicePush.enabled(this) || !DevicePush.permitted(this)) return
        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return
        val prefs = DevicePush.store(this)
        val owner = prefs.getString("owner", null) ?: return
        val choices = runCatching { WireAlerts.parse(JSONObject(prefs.getString("alerts", null)!!)) }.getOrNull() ?: return
        val now = Instant.now()
        val alert = WireAlert.select(message.data, owner, choices,
            prefs.getStringSet("interests", null) ?: topics.keys, prefs.getLong("revision", -1),
            prefs.getBoolean("pending", false), now, ZoneId.systemDefault()) ?: return

        val key = (owner + alert.id).keyDigest()
        val recent = runCatching { JSONObject(prefs.getString("seen", "{}")!!) }.getOrElse { JSONObject() }
        if (alert.seen(recent.optString(key))) return
        DevicePush.channels(this)
        val urgent = alert.priority != "important"
        val channel = if (urgent) DevicePush.BREAKING else DevicePush.IMPORTANT
        val intent = Intent(this, MainActivity::class.java).setAction(DevicePush.OPEN)
            .setIdentifier(key).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra("wire", if (alert.priority == "test") "latest" else alert.id)
        val open = PendingIntent.getActivity(this, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val notification = NotificationCompat.Builder(this, channel)
            .setSmallIcon(R.drawable.ic_wire).setColor(0xFFBF211D.toInt())
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setContentTitle(alert.title).setContentText(alert.body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(alert.body))
            .setAutoCancel(true).setContentIntent(open)
            .setTimeoutAfter(Duration.between(now, alert.expiresAt).toMillis().coerceAtLeast(1))
            .build()
        if (owner != prefs.getString("owner", null) || !DevicePush.enabled(this)) return
        try {
            getSystemService(NotificationManager::class.java).notify(key, 1, notification)
        } catch (_: SecurityException) { return }
        if (recent.length() >= 200) recent.remove(recent.keys().next())
        recent.put(key, alert.priority)
        prefs.edit(commit = true) { putString("seen", recent.toString()) }
    }
}
