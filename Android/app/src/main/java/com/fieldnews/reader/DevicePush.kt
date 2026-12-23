package com.fieldnews.reader

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.edit
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.tasks.await
import org.json.JSONObject
import java.time.ZoneId
import java.util.UUID

/** Registration is per installation, separate from the account's shared editorial choices. */
internal object DevicePush {
    const val BREAKING = "newsman.breaking"
    const val IMPORTANT = "newsman.important"
    const val OPEN = BuildConfig.APPLICATION_ID + ".OPEN_WIRE"
    private const val INSTALLATION = "newsman.push.installation"
    private const val JOB = 5409
    private val mutex = Mutex()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    enum class State { Off, Waiting, Connecting, Active, Retry, Blocked }
    val status = MutableStateFlow(State.Off)
    fun store(app: Context) = app.getSharedPreferences("newsman-alerts", Context.MODE_PRIVATE)
    fun enabled(app: Context) = store(app).getBoolean("allow", false)
    fun configured(app: Context) = FirebaseApp.getApps(app).isNotEmpty()
    fun permitted(app: Context) = NotificationManagerCompat.from(app).areNotificationsEnabled()

    fun channels(app: Context) {
        val manager = app.getSystemService(NotificationManager::class.java)
        manager.createNotificationChannels(listOf(
            NotificationChannel(BREAKING, "Breaking news", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "Urgent updates from 24h Live"
            },
            NotificationChannel(IMPORTANT, "Important news", NotificationManager.IMPORTANCE_DEFAULT).apply {
                description = "Important reports matching your interests"
            }
        ))
    }

    private fun installation(app: Context): String {
        val vault = SessionVault(app)
        return vault.load(INSTALLATION) ?: UUID.randomUUID().toString().also { vault.save(INSTALLATION, it) }
    }

    fun setEnabled(app: Application, allow: Boolean) {
        store(app).edit { putBoolean("allow", allow) }
        if (!allow) app.getSystemService(NotificationManager::class.java).cancelAll()
        reconcile(app, true)
    }

    fun detach(app: Application) {
        if (!store(app).contains("owner")) return
        store(app).edit {
            remove("owner")
            remove("slot")
            remove("revision")
            remove("pending")
            remove("alerts")
            remove("interests")
        }
        app.getSystemService(NotificationManager::class.java).cancelAll()
        reconcile(app)
    }

    fun restore(app: Application, slot: String?) {
        if (store(app).getString("slot", null) != slot?.keyDigest()) detach(app)
    }

    fun attach(app: Application, slot: String, reader: String, prefs: WireAlerts, interests: Set<String>) {
        if (!configured(app) || reader.isBlank()) return
        val store = store(app)
        if (store.getString("owner", null) != reader.keyDigest()) detach(app)
        store.edit {
            putString("owner", reader.keyDigest())
            putString("slot", slot.keyDigest())
            putString("alerts", prefs.json().toString())
            putStringSet("interests", interests)
        }
        reconcile(app)
    }

    fun remember(app: Application, slot: String, prefs: WireAlerts, interests: Set<String>, revision: Long? = null) {
        val store = store(app)
        if (store.getString("slot", null) != slot.keyDigest()) return
        store.edit {
            putString("alerts", prefs.json().toString())
            putStringSet("interests", interests)
            putBoolean("pending", revision == null)
            if (revision != null) putLong("revision", revision)
        }
    }

    fun reconcile(app: Application, force: Boolean = false) {
        if (!configured(app)) return
        scope.launch {
            if (!sync(app, force)) schedule(app)
        }
    }

    // Work out the desired owner and permission inside the lock. No queued write
    // may re-enable a registration after the user turns it off or switches account.
    suspend fun sync(app: Application, force: Boolean) = mutex.withLock {
        val store = store(app)
        val owner = store.getString("owner", null)
        val allow = enabled(app)
        val permission = permitted(app)
        val wanted = allow && permission && owner != null
        val inactive = when {
            !allow -> State.Off
            !permission -> State.Blocked
            else -> State.Waiting
        }
        if (!wanted && !store.contains("registration")) {
            status.value = inactive
            return@withLock true
        }
        try {
            if (wanted) channels(app)
            val zone = ZoneId.systemDefault().id
            val token = if (wanted) withTimeout(35_000) { FirebaseMessaging.getInstance().token.await() } else ""
            val fingerprint = "$owner|$zone|$token".keyDigest()
            val age = System.currentTimeMillis() - store.getLong("updated", 0)
            if (!force && wanted && store.getString("registration", null) == fingerprint && age in 0..86_400_000L) {
                status.value = State.Active
                return@withLock true
            }
            status.value = State.Connecting
            val data = JSONObject().put("installation", installation(app)).put("enabled", wanted)
            if (wanted) {
                check(owner == store.getString("owner", null) && enabled(app) && permitted(app))
                data.put("platform", "android").put("environment", "production")
                    .put("timeZone", zone).put("token", token)
                // A lost response can still mean that the server accepted the
                // token. Remember to disable such a registration if opted out.
                store.edit(commit = true) { putString("registration", "pending") }
            }
            val response = NewsService(app).pushCall(if (wanted) owner else null, "push/device", data)
            check(response.getBoolean("ok"))
            store.edit {
                putString("registration", if (wanted) fingerprint else null)
                putLong("updated", System.currentTimeMillis())
            }
            status.value = if (wanted) State.Active else inactive
            true
        } catch (failure: Exception) {
            currentCoroutineContext().ensureActive()
            status.value = State.Retry
            false
        }
    }

    suspend fun test(app: Application, user: String): String = withContext(Dispatchers.IO) {
        try {
            check(user.isNotBlank() && status.value == State.Active && enabled(app) && permitted(app))
            val owner = user.keyDigest()
            check(store(app).getString("owner", null) == owner)
            val body = JSONObject().put("installation", mutex.withLock { installation(app) })
            val result = NewsService(app).pushCall(owner, "push/test", body)
            check(result.optBoolean("ok"))
            "Test sent. Check your notifications."
        } catch (e: CancellationException) {
            throw e
        } catch (e: ServiceError) {
            when (e.code) {
                429 -> "Please wait a minute before sending another test."
                503 -> "Push delivery is unavailable. Try again later."
                else -> "Delivery failed. Reconnect and try again."
            }
        } catch (_: Exception) {
            "Check your notification permission and network, then try again."
        }
    }

    fun schedule(context: Context) {
        val prefs = store(context)
        if (!enabled(context) && !prefs.contains("registration")) return
        val task = JobInfo.Builder(JOB, ComponentName(context, PushRegistrationJob::class.java))
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            .setBackoffCriteria(30_000, JobInfo.BACKOFF_POLICY_EXPONENTIAL).build()
        context.getSystemService(JobScheduler::class.java).schedule(task)
    }
}

class PushRegistrationJob : JobService() {
    private var task: Job? = null
    override fun onStartJob(params: JobParameters): Boolean {
        task = CoroutineScope(Dispatchers.IO).launch {
            val success = DevicePush.sync(application, true)
            ensureActive()
            jobFinished(params, !success)
        }
        return true
    }
    override fun onStopJob(params: JobParameters): Boolean {
        task?.cancel()
        return true
    }
}

class PushTimeZoneReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_TIMEZONE_CHANGED) DevicePush.schedule(context)
    }
}
