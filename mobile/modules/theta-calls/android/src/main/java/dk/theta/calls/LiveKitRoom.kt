package dk.theta.calls

import android.util.Log
import dk.theta.calls.core.CallConstants
import dk.theta.calls.core.Event
import dk.theta.calls.core.GridLayout
import dk.theta.calls.core.str
import io.livekit.android.events.DisconnectReason
import io.livekit.android.events.RoomEvent
import io.livekit.android.events.collect
import io.livekit.android.room.Room
import io.livekit.android.room.participant.RemoteParticipant
import io.livekit.android.room.track.LocalVideoTrack
import io.livekit.android.room.track.Track
import io.livekit.android.room.track.VideoTrack
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONObject

/**
 * One remote person in a group call, as the grid draws them (spec §7.3). Times are epoch ms. Compared by value: the
 * room tells the screen only of a change (their audio level, which changes all the time, is read by id: [LiveKitRoom.level]).
 */
data class RemotePeer(
    val userId: Long,
    val joinedAt: Long,
    val lastSpokeAt: Long?,
    /** Their camera while it is subscribed and on. */
    val video: VideoTrack?,
    val audioOn: Boolean,
    /** false only while a publication of theirs has no track yet (`GridLayout.hasMedia`). */
    val hasMedia: Boolean,
) {
    val remote: GridLayout.Remote get() = GridLayout.Remote(userId, joinedAt, lastSpokeAt)
}

/**
 * One LiveKit room for one call, turned into machine `Event`s on the main thread. Nothing reaches the
 * machine once we leave. Never logs the token or a name. The screen hears three more things: the other
 * person's camera ([remoteVideo], null while off: the picture, auto-hide and the locks), our own published camera
 * ([localVideo]), the audio outputs ([audio], A9) and, for a group, everyone in the room ([peers]). [room] may be
 * the one the preview was made from.
 */
class LiveKitRoom(
    val room: Room,
    /** A9's default order: the speaker before the earpiece (the camera on at connect, or a group call, ruling N). */
    private val speakerFirst: Boolean,
    private val sink: (Event) -> Unit,
    private val remoteVideo: (VideoTrack?) -> Unit,
    private val localVideo: (LocalVideoTrack?) -> Unit,
    private val peers: (List<RemotePeer>) -> Unit,
    /** The call's log (`CallLog.add`): connect and room codes, never the URL or the token. */
    private val log: (String, String?) -> Unit,
    audio: (AudioOutputs) -> Unit,
) {
    private val scope = MainScope()
    private var connecting: Job? = null

    /** Every mic change runs in the order asked: a fast retry cannot interleave with a pending unpublish. */
    private val micLock = Mutex()
    private var leaving = false
    private var shownRemote: VideoTrack? = null
    /** When a remote the server gave no `joinedAt` was first seen. */
    private val firstSeen = mutableMapOf<Long, Long>()
    private var shownPeers: List<RemotePeer>? = null
    private val stopListening = CallAudio.listen(room) { if (!leaving) audio(it) }

    /** Remotes already in the room join first, then `RoomConnected`; a failure is a lost connection. */
    fun connect(url: String, token: String) {
        CallAudio.applyDefault(room, speakerFirst)
        // Launched first: subscribed before the connect below starts.
        scope.launch { room.events.collect { onEvent(it) } }
        log("connect:start", null)
        connecting = scope.launch {
            try {
                room.connect(url, token)
                if (leaving) return@launch
                log("connect:ok", null)
                for (p in room.remoteParticipants.values) userId(p)?.let { sink(Event.RemoteJoined(it)) }
                sink(Event.RoomConnected)
                checkPeers()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w(TAG, "connect failed: ${e.javaClass.simpleName}")
                if (!leaving) {
                    // The log scrubs a URL's query (the token) and addresses out of the message.
                    log("connect:fail", CallService.describe(e, 120))
                    sink(Event.Disconnected(byUser = false))
                }
            }
        }
    }

    /** The first remote camera that is subscribed and not muted: told on a change only. */
    private fun checkVideo() {
        val track = room.remoteParticipants.values.firstNotNullOfOrNull { p ->
            p.trackPublications.values.firstOrNull { it.kind == Track.Kind.VIDEO && it.source == Track.Source.CAMERA && it.track != null && !it.muted }
                ?.track as? VideoTrack
        }
        if (track === shownRemote) return
        shownRemote = track
        remoteVideo(track)
    }

    /** Everyone in the room, read again after anything that may change the grid: told on a change only. */
    private fun checkPeers() {
        val now = System.currentTimeMillis()
        val list = room.remoteParticipants.values.mapNotNull { p ->
            val id = userId(p) ?: return@mapNotNull null
            val pubs = p.trackPublications.values
            RemotePeer(
                userId = id,
                joinedAt = p.joinedAt ?: firstSeen.getOrPut(id) { now },
                lastSpokeAt = p.lastSpokeAt,
                video = pubs.firstOrNull { it.kind == Track.Kind.VIDEO && it.source == Track.Source.CAMERA && it.track != null && !it.muted }
                    ?.track as? VideoTrack,
                audioOn = p.isMicrophoneEnabled,
                hasMedia = GridLayout.hasMedia(pubs.size, pubs.count { it.track != null }),
            )
        }
        if (list == shownPeers) return
        shownPeers = list
        peers(list)
    }

    /** Someone's audio level now, 0–1 (the tiles' bars poll it every 200 ms, appendix §4.7). */
    fun level(userId: Long): Float =
        room.remoteParticipants.values.firstOrNull { userId(it) == userId }?.audioLevel ?: 0f

    fun setMicrophone(on: Boolean) {
        scope.launch {
            try {
                micLock.withLock { room.localParticipant.setMicrophoneEnabled(on) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w(TAG, "mic: ${e.javaClass.simpleName}")
            }
        }
    }

    /**
     * The mic's capture died with a refused service (A2, Build A T8): unpublished and stopped, so the next
     * `setMicrophone(true)` publishes a fresh track and the audio stack records again (an unmute would not).
     */
    fun releaseMicrophone() {
        scope.launch {
            try {
                micLock.withLock {
                    room.localParticipant.getTrackPublication(Track.Source.MICROPHONE)?.track?.let { room.localParticipant.unpublishTrack(it) }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w(TAG, "mic release: ${e.javaClass.simpleName}")
            }
        }
    }

    fun setCamera(on: Boolean) {
        scope.launch {
            try {
                room.localParticipant.setCameraEnabled(on)
                // The same track as the preview's when one ran (LiveKit's default camera track): the picture does not blink.
                if (!leaving) localVideo(room.localParticipant.getTrackPublication(Track.Source.CAMERA)?.track as? LocalVideoTrack)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w(TAG, "camera: ${e.javaClass.simpleName}")
            }
        }
    }

    /** Our local mic level, 0–100 (the debug line). */
    val localLevel: Int get() = (room.localParticipant.audioLevel * 100).toInt().coerceIn(0, 100)

    /**
     * Nothing more reaches the machine (the scope goes first), the leave goes out (`disconnect` sends it), and the
     * room is released once a connect still running has ended, at most [RELEASE_WAIT_MS] later (Fable #5): released
     * under a running connect, LiveKit would use what it had just freed. The wait suspends, never blocks the main thread.
     */
    fun leave() {
        if (leaving) return
        leaving = true
        stopListening()
        val running = connecting
        scope.cancel()
        try {
            room.disconnect()
        } catch (e: Exception) {
            Log.w(TAG, "leave: ${e.javaClass.simpleName}")
        }
        MainScope().launch {
            if (running != null) withTimeoutOrNull(RELEASE_WAIT_MS) { running.join() }
            try {
                room.release()
            } catch (e: Exception) {
                Log.w(TAG, "release: ${e.javaClass.simpleName}")
            }
            cancel()
        }
    }

    private fun onEvent(e: RoomEvent) {
        if (leaving) return
        when (e) {
            is RoomEvent.TrackSubscribed, is RoomEvent.TrackUnsubscribed, is RoomEvent.TrackMuted, is RoomEvent.TrackUnmuted,
            is RoomEvent.TrackUnpublished, is RoomEvent.ParticipantDisconnected, is RoomEvent.Reconnected -> checkVideo()
            else -> Unit
        }
        when (e) {
            is RoomEvent.TrackSubscribed, is RoomEvent.TrackUnsubscribed, is RoomEvent.TrackMuted, is RoomEvent.TrackUnmuted,
            is RoomEvent.TrackPublished, is RoomEvent.TrackUnpublished, is RoomEvent.ParticipantConnected,
            is RoomEvent.ParticipantDisconnected, is RoomEvent.ActiveSpeakersChanged, is RoomEvent.Reconnected,
            -> checkPeers()
            else -> Unit
        }
        when (e) {
            is RoomEvent.ParticipantConnected -> userId(e.participant)?.let { sink(Event.RemoteJoined(it)) }
            // Only someone leaving a connected room: a full reconnect drops every remote and brings them back (iOS A1).
            is RoomEvent.ParticipantDisconnected ->
                if (room.state == Room.State.CONNECTED) userId(e.participant)?.let { sink(Event.RemoteLeft(it)) }
            // A signal on `theta.call`: {"type": "busy" | "declined" | "expired" | "cancelled"}.
            is RoomEvent.DataReceived -> if (e.topic == CallConstants.SIGNAL_TOPIC) {
                val type = try {
                    JSONObject(String(e.data, Charsets.UTF_8)).str("type")
                } catch (_: Exception) {
                    null
                }
                if (type != null) sink(Event.Signal(type))
            }
            is RoomEvent.Reconnecting -> {
                log("room:reconnecting", null)
                sink(Event.Reconnecting)
            }
            is RoomEvent.Reconnected -> {
                log("room:reconnected", null)
                sink(Event.Reconnected)
            }
            is RoomEvent.Disconnected -> {
                log("room:disconnected", e.reason?.name)
                sink(if (e.reason == DisconnectReason.ROOM_DELETED) Event.RoomDeleted else Event.Disconnected(byUser = false))
            }
            else -> Unit
        }
    }

    private companion object {
        const val TAG = "ThetaCalls"
        const val RELEASE_WAIT_MS = 2_000L

        /** The server's identity is the user's public id. */
        fun userId(p: RemoteParticipant): Long? = p.identity?.value?.toLongOrNull()
    }
}
