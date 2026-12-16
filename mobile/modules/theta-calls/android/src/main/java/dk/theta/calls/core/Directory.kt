// Ported from ios/Core/Directory.swift at 6dac27d9e
package dk.theta.calls.core

import org.json.JSONObject

/** The subset of `Conversation` the native side needs: names and avatars (R15). */
data class Avatar(val small: String, val medium: String, val large: String) {
    companion object {
        fun from(o: JSONObject) = Avatar(o.getString("small"), o.getString("medium"), o.getString("large"))
    }
}

data class Directory(
    val id: Long,
    val name: String?,
    val isGroup: Boolean,
    val participantCount: Int,
    val avatar: Avatar,
    val participants: List<Seat>,
    val activeCall: ActiveCall?,
) {
    data class User(val id: Long, val name: String?, val avatar: Avatar)
    data class Seat(val user: User, val isSelf: Boolean)
    data class ActiveCall(val id: Long, val media: Media, val kind: Call.Kind, val participantCount: Int, val startedBy: Long?, val joined: Boolean)

    /** The thread's own name, else the other people's names. */
    fun title(strings: CallStrings, names: (Seat) -> String): String {
        if (!name.isNullOrEmpty()) return name
        return strings.names(participants.filter { !it.isSelf }.map(names))
    }

    companion object {
        fun from(o: JSONObject) = Directory(
            id = o.long("id"),
            name = o.str("name"),
            isGroup = o.bool("isGroup"),
            participantCount = o.getInt("participantCount"),
            avatar = Avatar.from(o.getJSONObject("avatar")),
            participants = o.arr("participants").map { s ->
                val u = s.getJSONObject("user")
                Seat(User(u.long("id"), u.str("name"), Avatar.from(u.getJSONObject("avatar"))), s.bool("isSelf"))
            },
            activeCall = o.obj("activeCall")?.let {
                ActiveCall(
                    it.long("id"), Media.parse(it.getString("media")),
                    Call.Kind.entries.first { k -> k.name.lowercase() == it.getString("kind") },
                    it.getInt("participantCount"), it.longOrNull("startedBy"), it.bool("joined"),
                )
            },
        )

        /** An avatar path is relative to the site's origin: `apiBase` without `/api/v1`. An absolute URL stays. */
        fun avatarUrl(path: String, apiBase: String): String {
            if (path.startsWith("http://") || path.startsWith("https://")) return path
            val origin = apiBase.trimEnd('/').removeSuffix("/api/v1")
            return origin + (if (path.startsWith("/")) path else "/$path")
        }
    }
}
