function hasRequiredParticipantInfo(participantInfo) {
  return Boolean(
    participantInfo &&
    typeof participantInfo.fullName === "string" &&
    participantInfo.fullName.trim() &&
    typeof participantInfo.email === "string" &&
    participantInfo.email.trim()
  );
}

module.exports = { hasRequiredParticipantInfo };
