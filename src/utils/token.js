const jwt = require('jsonwebtoken');

// Generates a signed JWT containing the user's ID
const generateToken = (userId) => {
  return jwt.sign(
    { userId },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || '1d' }
  );
};

// Generates a short-lived token scoped to one user, one document, and one password version
const generateDocumentAccessToken = (userId, documentId, passwordVersion = 0) => {
  return jwt.sign(
    {
      purpose: 'document_access',
      userId: String(userId),
      documentId: String(documentId),
      pwv: passwordVersion,
    },
    process.env.JWT_SECRET,
    { expiresIn: '10m' }
  );
};

// Verifies a document-access token matches the user, document, and current password version
const verifyDocumentAccessToken = (token, expectedUserId, expectedDocumentId, expectedPasswordVersion = 0) => {
  if (!token || typeof token !== 'string') {
    return false;
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    return (
      decoded.purpose === 'document_access' &&
      decoded.userId === String(expectedUserId) &&
      decoded.documentId === String(expectedDocumentId) &&
      decoded.pwv === expectedPasswordVersion
    );
  } catch {
    return false;
  }
};

module.exports = {
  generateToken,
  generateDocumentAccessToken,
  verifyDocumentAccessToken,
};
