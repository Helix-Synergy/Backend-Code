const mongoose = require('mongoose');

const visitorCountSchema = new mongoose.Schema({
  subdomain: {
    type: String,
    required: true,
    unique: true,
    trim: true,
  },
  total_visits: {
    type: Number,
    default: 0,
  },
  unique_visits: {
    type: Number,
    default: 0,
  },
}, { timestamps: true });

module.exports = mongoose.model('VisitorCount', visitorCountSchema);
