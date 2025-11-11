const express = require('express');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const dotenv = require('dotenv');
const cors = require('cors');
const helmet = require('helmet'); // ADD THIS
const axios = require('axios'); // ADD THIS
const { getModelForRequest } = require('./model-switcher');

dotenv.config();

const app = express();
// FIX: Use environment port for production
const port = process.env.PORT || 8000;
const host = process.env.NODE_ENV === 'production' ? '0.0.0.0' : 'localhost';

// Define allowed origins
const allowedOrigins = [
  'http://localhost:5173', // Your local frontend
  process.env.FRONTEND_URL // Your deployed frontend URL from .env
].filter(Boolean); // Filter out undefined/null values

// Middleware
app.use(cors({ origin: allowedOrigins })); // Restrict requests to allowed origins
app.use(express.json()); // To parse JSON request bodies
app.use(helmet()); // ADD THIS for security

// --- Configure Gemini ---
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
if (!GEMINI_API_KEY) {
  throw new Error("GEMINI_API_KEY not found in .env file");
}
const genAI = new GoogleGenerativeAI(GEMINI_API_KEY);

const WEATHERAPI_API_KEY = process.env.WEATHERAPI_API_KEY;
if (!WEATHERAPI_API_KEY) {
  console.warn("WEATHERAPI_API_KEY not found in .env file. Detailed weather feature might not work correctly.");
}

// Minimum response time in milliseconds (10 seconds)
const MIN_RESPONSE_TIME_MS = 8000;

// **Add this route:**
app.get('/', (req, res) => {
  res.send('The server is up and running!');
});


// --- API Endpoint ---
app.post('/api/chat', async (req, res) => {
  const startTime = Date.now();
  try {
    const { history, message } = req.body;

    // More robust validation
    if (typeof message !== 'string' || !message.trim()) {
      return res.status(400).json({ error: 'A non-empty message string is required' });
    }

    if (history && !Array.isArray(history)) {
      return res.status(400).json({ error: 'If provided, history must be an array' });
    }

    // Dynamically select the model based on the input message length
    const { model } = await getModelForRequest(genAI, message);

    // FIX: Ensure history starts with a 'user' role if it's not empty.
    let sanitizedHistory = history || [];
    const firstUserIndex = sanitizedHistory.findIndex(item => item.role === 'user');
    if (firstUserIndex > 0) {
      sanitizedHistory = sanitizedHistory.slice(firstUserIndex);
    }

    // The genAI SDK expects a specific format for history.
    // We will build the prompt with history here.
    const chat = model.startChat({
      history: sanitizedHistory,
      generationConfig: {
        maxOutputTokens: 1000,
      },
    });

    const result = await chat.sendMessage(message);
    const response = await result.response;
    const text = response.text();

    const endTime = Date.now();
    const duration = endTime - startTime;

    if (duration < MIN_RESPONSE_TIME_MS) {
      const delay = MIN_RESPONSE_TIME_MS - duration;
      console.log(`AI response took ${duration}ms. Waiting for an additional ${delay}ms.`);
      await new Promise(resolve => setTimeout(resolve, delay));
    }

    res.json({ response: text }); // Send response after potential delay

  } catch (error) {
    console.error('Error communicating with Gemini API:', error);
    res.status(500).json({ error: 'Failed to get response from AI' });
  }
});

// --- Simple Current Weather API Endpoint (for the small widget) ---
app.get('/api/weather', async (req, res) => {
  if (!WEATHERAPI_API_KEY) {
    return res.status(500).json({ error: 'WeatherAPI.com key is not configured on the server.' });
  }

  const { lat, lon } = req.query;
  if (!lat || !lon) {
    return res.status(400).json({ error: 'Latitude and longitude are required' });
  }

  try {
    const weatherUrl = `https://api.weatherapi.com/v1/current.json?key=${WEATHERAPI_API_KEY}&q=${lat},${lon}`;
    const weatherResponse = await axios.get(weatherUrl);
    res.json(weatherResponse.data);
  } catch (error) {
    console.error('Error fetching weather data:', error.response ? error.response.data : error.message);
    res.status(500).json({ error: 'Failed to fetch weather data' });
  }
});

// --- Detailed Weather API Endpoint (for the dialog) ---
app.get('/api/detailed-weather', async (req, res) => {
  if (!WEATHERAPI_API_KEY) {
    return res.status(500).json({ error: 'WeatherAPI.com key is not configured on the server.' });
  }

  const { lat, lon } = req.query;
  if (!lat || !lon) {
    return res.status(400).json({ error: 'Latitude and longitude are required' });
  }

  try {
    // Fetch current and 3-day forecast (WeatherAPI.com free tier limit)
    const forecastUrl = `https://api.weatherapi.com/v1/forecast.json?key=${WEATHERAPI_API_KEY}&q=${lat},${lon}&days=3`;
    const forecastResponse = await axios.get(forecastUrl);
    const forecastData = forecastResponse.data;

    // Mock historical data for the previous 3 days
    // WeatherAPI.com's history.json endpoint requires a paid plan.
    const historicalData = [];
    const today = new Date();
    for (let i = 1; i <= 3; i++) {
      const pastDate = new Date(today);
      pastDate.setDate(today.getDate() - i);
      const formattedDate = pastDate.toISOString().split('T')[0]; // YYYY-MM-DD

      // In a real application with a paid plan, you would call history.json here:
      // const historyUrl = `https://api.weatherapi.com/v1/history.json?key=${WEATHERAPI_API_KEY}&q=${lat},${lon}&dt=${formattedDate}`;
      // const historyResponse = await axios.get(historyUrl);
      // historicalData.push(historyResponse.data.forecast.forecastday[0]); // Extract relevant day data

      // Mock data for demonstration purposes
      historicalData.push({
        date: formattedDate,
        day: {
          maxtemp_c: parseFloat(((20 - i * 2) + Math.random() * 5).toFixed(1)),
          mintemp_c: parseFloat(((10 - i * 1) + Math.random() * 3).toFixed(1)),
          condition: {
            text: i === 1 ? "Partly cloudy" : (i === 2 ? "Sunny" : "Light rain"),
            icon: i === 1 ? "//cdn.weatherapi.com/weather/64x64/day/116.png" : (i === 2 ? "//cdn.weatherapi.com/weather/64x64/day/113.png" : "//cdn.weatherapi.com/weather/64x64/day/296.png")
          }
        }
      });
    }

    res.json({
      location: forecastData.location,
      current: forecastData.current,
      historical: historicalData.reverse(), // Show oldest first
      forecast: forecastData.forecast.forecastday // WeatherAPI free tier gives 3 days, including today.
    });

  } catch (error) {
    console.error('Error fetching detailed weather data:', error.response ? error.response.data : error.message);
    res.status(500).json({ error: 'Failed to fetch detailed weather data' });
  }
});

app.listen(port, host, () => {
  // FIX: Show the dynamic port and host
    console.log(`✅ Server running at http://${host}:${port}`);
});